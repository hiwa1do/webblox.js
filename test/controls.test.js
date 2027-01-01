import { test } from "node:test";
import assert from "node:assert/strict";
import app from "../api/index.js";

test("Vercel serves the game controls with isolation and HEAD support", async () => {
  const url = "https://example.com/blox/controls.js";
  const response = await app.fetch(new Request(url));
  assert.equal(response.status, 200);
  assert.match(response.headers.get("Content-Type"), /javascript/);
  assert.equal(response.headers.get("Cross-Origin-Embedder-Policy"), "require-corp");
  assert.equal(response.headers.get("Cache-Control"), "no-cache");
  assert.match(await response.text(), /export function installGameControls/);
  assert.equal((await app.fetch(new Request(url, { method: "HEAD" }))).body, null);
});

test("the host installs controls before starting the Roblox engine", async t => {
  t.mock.method(globalThis, "fetch", async () => new Response(`
    function sessionFromDump(dump) { return null;
}

// Puts a candidate session
    async function ensureSession() { return null;
}

// ---- Launcher
    async function boot() {
      await ensureSession();
      await loadScript('WasmPlayer.js');
    }
  `));
  const response = await app.fetch(new Request("https://example.com/blox/host.js"));
  assert.equal(response.status, 200);
  const source = await response.text();
  assert.ok(source.indexOf('import("./controls.js")') < source.indexOf("await loadScript('WasmPlayer.js')"));
  assert.match(source, /installGameControls\(document.getElementById\("canvas"\)\)/);
});
