import { once } from "node:events";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import WebSocket from "ws";
import { createApp } from "../src/server.js";

const server = createApp();
let origin;
const get = globalThis.fetch;

before(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = "http://127.0.0.1:" + server.address().port;
});
after(() => server.close());

test("home replaces upstream and remembered Wisp endpoints", async t => {
  t.mock.method(globalThis, "fetch", async () => new Response(`
    <style></style>
    var W1SP_ENDPOINTS = ['wss://old.example/'];
    var saved = localStorage.getItem('pzW1sp');
    function createTab(url) {
      frame: controller.createFrame(iframe),
      var first = pendingUrl || PROXY_HOME;
    }
    function boot() {
  handleHashTarget();
    }`));
  const response = await get(origin);
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.doesNotMatch(html, /old\.example|localStorage\.getItem\('pzW1sp'\)/);
  assert.match(html, /wss:\/\/overcloaked\.org\/wisp\//);
  assert.match(html, /createBloxLaunchPlugin/);
  assert.match(html, /import\('\/session.js'\)/);
  assert.match(html, /installSessionUI/);
});

test("launch redirects preserve parameters and use overcloaked Wisp", async () => {
  for (const protocol of ["http", "https"]) {
    const path = protocol === "http" ? "/blox/" : "/blox/index.html";
    const response = await get(origin + path + "?placeId=123", {
      redirect: "manual", headers: { "X-Forwarded-Proto": protocol }
    });
    assert.equal(response.status, 302);
    const url = new URL(response.headers.get("location"));
    assert.equal(url.searchParams.get("placeId"), "123");
    assert.equal(url.searchParams.get("wisp"), "wss://overcloaked.org/wisp/");
  }
});

test("streams partial assets with isolation and range headers", async t => {
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.headers.get("Range"), "bytes=0-2");
    return new Response("abc", { status: 206, headers: { "Content-Range": "bytes 0-2/10" } });
  });
  const response = await get(origin + "/blox/host.css", { headers: { Range: "bytes=0-2" } });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get("Content-Range"), "bytes 0-2/10");
  assert.equal(response.headers.get("Cross-Origin-Embedder-Policy"), "require-corp");
  assert.equal(await response.text(), "abc");
});

test("handles invalid paths, methods, HEAD and failed upstream requests", async t => {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("offline"); });
  t.mock.method(console, "error", () => {});
  assert.equal((await get(origin + "/%zz")).status, 400);
  assert.equal((await get(origin, { method: "POST" })).status, 405);
  assert.equal((await get(origin + "/missing")).status, 404);
  assert.equal((await get(origin + "/wisp/", { method: "HEAD" })).body, null);
  assert.equal((await get(origin)).status, 502);
});

test("Wisp sends flow control and rejects loopback TCP", { timeout: 3000 }, async t => {
  const ws = new WebSocket(origin + "/wisp/", { origin });
  t.after(() => ws.terminate());
  const [hello] = await once(ws, "message");
  assert.equal(hello[0], 3);
  assert.equal(hello.readUInt32LE(5), 128);
  ws.send(Buffer.concat([Buffer.from([1, 1, 0, 0, 0, 1, 80, 0]), Buffer.from("127.0.0.1")]));
  const [closed] = await once(ws, "message");
  assert.deepEqual([...closed], [4, 1, 0, 0, 0, 0x42]);
});

test("rejects cross-origin upgrades and incorrect WebSocket paths", async () => {
  for (const [path, source, status] of [["/wisp/", "https://other.example", 403], ["/", origin, 404]]) {
    const ws = new WebSocket(origin + path, { origin: source });
    const [error] = await once(ws, "error");
    assert.match(error.message, new RegExp(String(status)));
  }
});

test("accepts forwarded HTTPS upgrades and generates public launch URLs", async t => {
  const external = "https://preview.example:9443";
  const headers = {
    "X-Forwarded-Host": "preview.example:9443, internal",
    "X-Forwarded-Proto": "https, http"
  };
  const response = await get(origin + "/blox/", { redirect: "manual", headers });
  const url = new URL(response.headers.get("location"));
  assert.equal(url.origin, external);
  assert.equal(url.searchParams.get("wisp"), "wss://overcloaked.org/wisp/");
  for (const proto of ["https, http", "wss", ""]) {
    const ws = new WebSocket(origin + "/wisp/", {
      origin: external, headers: { ...headers, "X-Forwarded-Proto": proto }
    });
    t.after(() => ws.terminate());
    const [hello] = await once(ws, "message");
    assert.equal(hello[0], 3);
  }
});

function useTestCodespace(t) {
  const env = process.env;
  const name = env.CODESPACE_NAME;
  const domain = env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN;
  t.after(() => {
    if (name) env.CODESPACE_NAME = name;
    else delete env.CODESPACE_NAME;
    if (domain) env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN = domain;
    else delete env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN;
  });
  env.CODESPACE_NAME = "test-space";
  env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN = "app.github.dev";
}

test("accepts only the current Codespace port when forwarding headers are missing", async t => {
  useTestCodespace(t);
  const port = server.address().port;
  const connect = p => new WebSocket(origin + "/wisp/", {
    origin: "https://test-space-" + p + ".app.github.dev"
  });
  const ws = connect(port);
  t.after(() => ws.terminate());
  const [hello] = await once(ws, "message");
  assert.equal(hello[0], 3);
  const [error] = await once(connect(port + 1), "error");
  assert.match(error.message, /403/);
});

test("accepts the Codespaces tunnel's rewritten Host and Origin only for this forwarded port", async t => {
  useTestCodespace(t);
  const port = server.address().port;
  const host = "localhost:" + port;
  const headers = {
    Host: host,
    "X-Forwarded-Host": `test-space-${port}.app.github.dev`,
    "X-Forwarded-Proto": "https"
  };
  const connect = (source, overrides) => new WebSocket(origin + "/wisp/", {
    origin: source, headers: { ...headers, ...overrides }, handshakeTimeout: 3000
  });
  const local = "http://" + host;
  const ws = connect(local);
  t.after(() => ws.terminate());
  const [hello] = await once(ws, "message");
  assert.deepEqual([...hello], [3, 0, 0, 0, 0, 128, 0, 0, 0]);

  for (const [source, overrides] of [
    [local, { "X-Forwarded-Host": `other-space-${port}.app.github.dev` }],
    [local, { "X-Forwarded-Host": `test-space-${port + 1}.app.github.dev` }],
    [local, { "X-Forwarded-Proto": "http" }],
    [local, { Host: "localhost:" + (port + 1) }],
    [local, { "Sec-Fetch-Site": "cross-site" }],
    ["http://localhost:" + (port + 1), {}],
    ["https://other.example", {}]
  ]) {
    const [error] = await once(connect(source, overrides), "error");
    assert.match(error.message, /403/);
  }
});

test("PUBLIC_ORIGIN pins the expected host when the proxy rewrites headers", async t => {
  const external = "https://app.example";
  const pinned = createApp({ publicOrigin: external });
  pinned.listen(0, "127.0.0.1");
  await once(pinned, "listening");
  const local = "http://127.0.0.1:" + pinned.address().port;
  const ws = new WebSocket(local + "/wisp/", { origin: external });
  t.after(() => { ws.terminate(); pinned.close(); });
  const [hello] = await once(ws, "message");
  assert.equal(hello[0], 3);
  const [error] = await once(new WebSocket(local + "/wisp/", { origin: local }), "error");
  assert.match(error.message, /403/);
});

test("tester page and assets are local and only the intended files are served", async t => {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("offline"); });
  const response = await get(origin + "/wisp-tester");
  assert.equal(response.url, origin + "/wisp-tester/");
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /<h1>Scramjet Wisp tester<\/h1>/);
  assert.match(html, /<option value="scramjet" selected>/);
  assert.doesNotMatch(response.headers.get("Content-Security-Policy"), /wasm-unsafe-eval/);
  for (const file of ["style.css", "app.js", "probe.js", "scramjet.js"]) {
    const asset = await get(response.url + file, { method: "HEAD" });
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get("Content-Type"), file.endsWith(".css") ? /text\/css/ : /javascript/);
    if (file === "scramjet.js") {
      assert.match(asset.headers.get("Content-Security-Policy"), /'wasm-unsafe-eval'/);
    }
    assert.equal(asset.body, null);
  }
  assert.equal((await get(response.url + "..%2Fserver.js")).status, 404);
  assert.equal((await get(response.url + "index.html", { method: "POST" })).status, 405);
});

test("the tester checks the serving listener, independently of forwarded hosts", async () => {
  const response = await get(origin + "/wisp-tester/self-check", {
    headers: { "X-Forwarded-Host": "preview.invalid", "X-Forwarded-Proto": "https" }
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(response.headers.get("Content-Type"), "application/octet-stream");
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [3, 0, 0, 0, 0, 128, 0, 0, 0]);
  assert.equal((await get(origin + "/wisp-tester/self-check?url=ignored")).status, 404);
});

test("an unavailable upgrade handler cannot yield a successful internal check", async t => {
  const unavailable = createApp();
  unavailable.removeAllListeners("upgrade");
  unavailable.listen(0, "127.0.0.1");
  await once(unavailable, "listening");
  t.after(() => unavailable.close());
  const response = await get("http://127.0.0.1:" + unavailable.address().port + "/wisp-tester/self-check");
  assert.equal(response.status, 502);
  assert.equal(await response.text(), "");
});


test("critical engine config recovers from 404 and truncated JSON before serving a complete response", async t => {
  let calls = 0;
  const config = { LocalAssetURI: "rbxasset://models/InExperience/InExperience.rbxm", LocalAssetHash: "test" };
  t.mock.method(globalThis, "fetch", async url => {
    if (url.includes("client-version")) return Response.json({ clientVersionUpload: "version-test-config" });
    calls++;
    if (calls === 1) return new Response("Missing", { status: 404 });
    if (calls === 2) return new Response('{"LocalAssetURI":');
    return Response.json(config);
  });
  const path = origin + "/blox/engine/content/configs/InExperiencePatchConfig/InExperiencePatchConfig.json";
  const response = await get(path);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), config);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(calls, 3);
  assert.deepEqual(await (await get(path)).json(), config);
  assert.equal(calls, 3);
});


test("shader downloads recover from truncated upstream bodies", async t => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async url => {
    if (url.includes("client-version")) return Response.json({clientVersionUpload:"version-assets"});
    calls++;
    if (calls === 1) return new Response(new ReadableStream({start(controller) {
      controller.enqueue(new Uint8Array([1,2]));
      controller.error(new Error("terminated"));
    }}));
    return new Response(new Uint8Array([1,2,3,4]));
  });
  const response = await get(origin + "/blox/engine/shaders/shaders_webgpu.pack");
  assert.equal(response.status,200);
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())],[1,2,3,4]);
  assert.equal(response.headers.get("Content-Length"),"4");
  assert.equal(calls,2);
});

test("Scramjet retries partial GET responses without replaying POST requests", async () => {
  const {retryPartialTransfers} = await import("../worker.js");
  let calls=0;
  const transport={async request(){if(++calls<3)throw new TypeError("Request failed with error code 18: Transferred a partial file");return "complete";}};
  retryPartialTransfers(transport);
  assert.equal(await transport.request(new URL("https://example.com"),"GET"),"complete");
  assert.equal(calls,3);
  calls=0;
  await assert.rejects(transport.request(new URL("https://example.com"),"POST"),/partial file/);
  assert.equal(calls,1);
});
