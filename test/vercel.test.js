import { test } from "node:test";
import assert from "node:assert/strict";
import handler from "../api/index.js";

const origin = "https://webblox.example";
const request = (path, options) => handler.fetch(new Request(origin + path, options));

test("Vercel launch retains the public origin and parameters and defaults to Overcloaked", async () => {
  const response = await request("/blox/?placeId=123&gameInstanceId=example");
  assert.equal(response.status, 302);
  const target = new URL(response.headers.get("Location"));
  assert.equal(target.origin, origin);
  assert.equal(target.searchParams.get("placeId"), "123");
  assert.equal(target.searchParams.get("gameInstanceId"), "example");
  assert.equal(target.searchParams.get("wisp"), "wss://overcloaked.org/wisp/");
});

test("Vercel bundles the tester and selects the external relay", async () => {
  const response = await request("/wisp-tester/");
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /data-relay="wss:\/\/overcloaked.org\/wisp\/"/);
  assert.match(html, /Use Overcloaked/);
  assert.doesNotMatch(html, /Use this server|server also checks its listener/);
  for (const file of ["app.js", "probe.js", "scramjet.js", "style.css"]) {
    const asset = await request("/wisp-tester/" + file);
    assert.equal(asset.status, 200);
    assert.ok((await asset.text()).length);
  }
});

test("Vercel does not advertise a local relay or expose source files", async () => {
  const response = await request("/wisp/");
  assert.equal(response.status, 501);
  assert.match(await response.text(), /overcloaked.org/);
  assert.equal((await request("/wisp/", { method: "HEAD" })).body, null);
  for (const path of ["/wisp-tester/self-check", "/worker.js", "/src/server.js", "/package.json"]) {
    assert.equal((await request(path)).status, 404);
  }
});

test("Vercel preserves service worker headers and streams engine files larger than 4.5 MB", async t => {
  const bytes = new Uint8Array(5 * 1024 * 1024).fill(42);
  t.mock.method(globalThis, "fetch", async url => {
    if (url.includes("client-version")) return Response.json({ clientVersionUpload: "version-vercel" });
    return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(bytes);
      controller.close();
    }}));
  });
  const sw = await request("/sw.js");
  assert.equal(sw.headers.get("Service-Worker-Allowed"), "/");
  assert.match(sw.headers.get("Content-Type"), /javascript/);
  await sw.body.cancel();
  const response = await request("/blox/engine/WebClient.wasm");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cross-Origin-Opener-Policy"), "same-origin");
  assert.equal(response.headers.get("Cross-Origin-Embedder-Policy"), "require-corp");
  assert.equal(response.headers.get("Content-Length"), null);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
});
