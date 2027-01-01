import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import WebSocket from "ws";
import app from "../worker.js";
import { createApp } from "../src/server.js";
import { createAssetFetch } from "../src/assets.js";

test("application pages and browser assets work without runtime CDN fetches", async t => {
  t.mock.method(globalThis, "fetch", () => { throw new Error("Unexpected outbound application fetch"); });
  const home = await app.fetch(new Request("https://self.example/"));
  assert.equal(home.status, 200);
  const html = await home.text();
  assert.match(html, /var PROXY_HOSTS = \[location.origin\]/);
  assert.match(html, /var PROXY_REPO = '\/assets\/prox'/);
  assert.match(html, /wss:\/\/self.example\/wisp\//);
  assert.doesNotMatch(html, /cdn\.jsdelivr\.net|fastly\.jsdelivr\.net|gcore\.jsdelivr\.net|overcloaked/);
  assert.match(html, /installSessionUI/);
  const paths = ["/session.js", "/assets/prox/index.mjs", "/assets/prox/ik0qm3.js",
    "/assets/prox/myy6pq.js", "/assets/prox/wilqi3.wasm", "/assets/prox/7yjvt7.js",
    "/blox/host.js", "/blox/host.css", "/blox/epoxy.mjs", "/blox/controls.js", "/wisp-tester/", "/wisp-tester/probe.js"];
  for (const path of paths) {
    const response = await app.fetch(new Request("https://self.example" + path));
    assert.equal(response.status, 200, path);
    assert.ok((await response.arrayBuffer()).byteLength, path);
  }
  for (const path of ["/sw.js", "/x7q2.js", "/assets/prox/sw.js", "/assets/prox/sw-app.js"]) {
    const response = await app.fetch(new Request("https://self.example" + path));
    assert.equal(response.status, 200);
    assert.doesNotMatch(await response.text(), /cdn\.jsdelivr\.net/);
  }
});

test("launches and both login methods use the same host", async () => {
  const launch = await app.fetch(new Request("https://self.example/blox/?placeId=123"));
  const target = new URL(launch.headers.get("Location"));
  assert.equal(target.searchParams.get("wisp"), "wss://self.example/wisp/");
  const normal = await app.fetch(new Request("https://self.example/login"));
  assert.equal(normal.status, 302);
  assert.match(normal.headers.get("Location"), /www.roblox.com%2Flogin/);
  const token = await app.fetch(new Request("https://self.example/login?token=fake-test"));
  assert.equal(token.status, 200);
  assert.equal(token.headers.get("Referrer-Policy"), "no-referrer");
  assert.doesNotMatch(await token.text(), /fake-test/);
});

test("static files support ranges, HEAD, conditional requests and traversal rejection", async () => {
  const local = createAssetFetch({ remoteFetch() { throw new Error("Unexpected network"); } });
  const wasm = "asset:scramjet/assets/prox/wilqi3.wasm";
  const response = await local(wasm, { headers: { Range: "bytes=0-3" } });
  assert.equal(response.status, 206);
  assert.match(response.headers.get("Content-Range"), /^bytes 0-3\//);
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [0, 97, 115, 109]);
  const head = await local(wasm, { method: "HEAD" });
  assert.equal(head.body, null);
  assert.ok(Number(head.headers.get("Content-Length")) > 4);
  assert.equal((await local(wasm, { headers: { "If-None-Match": head.headers.get("ETag") } })).status, 304);
  assert.equal((await local(wasm, { headers: { Range: "bytes=999999999-" } })).status, 416);
  await assert.rejects(local("asset:scramjet/../../package.json"), /Invalid asset path/);
  assert.equal((await app.fetch(new Request("https://self.example/gh/unknown/project/file.js"))).status, 404);
});

async function cacheFixture(t, remoteFetch) {
  const cacheRoot = await mkdtemp(join(tmpdir(), "webblox-cache-test-"));
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));
  return { cacheRoot, fetch: createAssetFetch({ cacheRoot, remoteFetch }) };
}
const engine = "https://setup.rbxcdn.com/webclient/version-test-RobloxWebClient/WebClient.wasm";

test("engine files download once, persist across instances, and serve local ranges", async t => {
  let calls = 0;
  const fixture = await cacheFixture(t, async () => {
    calls++;
    return new Response(new Uint8Array([0, 97, 115, 109, 4, 5]));
  });
  const responses = await Promise.all([fixture.fetch(engine), fixture.fetch(engine)]);
  for (const response of responses) assert.equal((await response.arrayBuffer()).byteLength, 6);
  assert.equal(calls, 1);
  const offline = createAssetFetch({ cacheRoot: fixture.cacheRoot, remoteFetch() { throw new Error("offline"); } });
  const response = await offline(engine, { headers: { Range: "bytes=1-3" } });
  assert.equal(response.status, 206);
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [97, 115, 109]);
  assert.equal((await offline(engine, { method: "HEAD" })).headers.get("Content-Length"), "6");
});

test("failed and incomplete downloads never become cached engine files", async t => {
  let calls = 0;
  const fixture = await cacheFixture(t, async () => {
    calls++;
    if (calls === 1) return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new Uint8Array([1, 2]));
      controller.error(new Error("truncated"));
    }}));
    if (calls === 2) return new Response("not found", { status: 404 });
    return new Response("complete");
  });
  await assert.rejects(fixture.fetch(engine), /truncated/);
  assert.equal((await fixture.fetch(engine)).status, 404);
  const response = await fixture.fetch(engine);
  assert.equal(await response.text(), "complete");
  const folder = join(fixture.cacheRoot, "engine", "version-test");
  assert.deepEqual(await readdir(folder), ["WebClient.wasm"]);
});

test("invalid patch configuration is retried rather than persisted", async t => {
  let calls = 0;
  const config = { LocalAssetURI: "rbxasset://test", LocalAssetHash: "test" };
  const fixture = await cacheFixture(t, async () => new Response(++calls === 1 ? "{}" : JSON.stringify(config)));
  const url = engine.replace("WebClient.wasm", "content/configs/InExperiencePatchConfig/InExperiencePatchConfig.json");
  await assert.rejects(fixture.fetch(url), /Invalid engine patch configuration/);
  assert.deepEqual(await (await fixture.fetch(url)).json(), config);
  assert.equal(calls, 2);
});

test("engine version is pinned on disk and can be read without the network", async t => {
  const fixture = await cacheFixture(t, async () => Response.json({ clientVersionUpload: "version-pinned" }));
  const url = "https://clientsettings.roblox.com/v2/client-version/WebClientApp";
  assert.equal((await (await fixture.fetch(url)).json()).clientVersionUpload, "version-pinned");
  const offline = createAssetFetch({ cacheRoot: fixture.cacheRoot, remoteFetch() { throw new Error("offline"); } });
  assert.equal((await (await offline(url)).json()).clientVersionUpload, "version-pinned");
  assert.match(await readFile(join(fixture.cacheRoot, "engine-version.json"), "utf8"), /version-pinned/);
});

test("the bundled local relay handles WebSocket greetings and the tester self-check", async t => {
  const server = createApp();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  const client = new WebSocket(origin + "/wisp/", { origin });
  t.after(() => client.terminate());
  const [greeting] = await once(client, "message");
  assert.equal(greeting[0], 3);
  const check = await globalThis.fetch(origin + "/wisp-tester/self-check");
  assert.equal(check.status, 200);
  assert.deepEqual(Buffer.from(await check.arrayBuffer()), greeting);
});
