import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeSession, applySession, captureLoginToken } from "../src/session.js";
import handler from "../api/index.js";

const value = "_|WARNING:-DO-NOT-SHARE-THIS.test-session-fixture";

test("login without a cookie opens Roblox's normal sign-in page", async () => {
  const response = await handler.fetch(new Request("https://example.com/login"));
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("Location"), "/#url:https%3A%2F%2Fwww.roblox.com%2Flogin");
});

test("URL login removes the query immediately and releases the decoded token only once", () => {
  const calls = [];
  const take = captureLoginToken({ href: "https://example.com/login?token=" + encodeURIComponent(value) }, {
    replaceState(...args) { calls.push(args); }
  });
  assert.deepEqual(calls, [[null, "", "/"]]);
  assert.equal(take(), value);
  assert.equal(take(), "");
});

test("the login route never reflects or forwards the cookie and disables caching and referrers", async t => {
  const source = `<!doctype html><html><head><style></style></head><body><script>
    var W1SP_ENDPOINTS = ['wss://old.example/'];
    var saved = localStorage.getItem('pzW1sp');
    function createTab(url) { frame: controller.createFrame(iframe), }
    var first = pendingUrl || PROXY_HOME;
    function boot() {
  handleHashTarget();
    }
  </script></body></html>`;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.doesNotMatch(String(url) + JSON.stringify(options), /test-session-fixture/);
    return new Response(source);
  });
  for (const method of ["GET", "HEAD"]) {
    const response = await handler.fetch(new Request("https://example.com/login?token=" + encodeURIComponent(value), { method }));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("Referrer-Policy"), "no-referrer");
    if (method === "HEAD") {
      assert.equal(response.body, null);
    } else {
      const html = await response.text();
      assert.doesNotMatch(html, /test-session-fixture/);
      assert.match(html, /initialToken: window.__webbloxTakeLoginToken/);
      assert.ok(html.indexOf("history.replaceState") < html.indexOf("<style>"));
    }
  }
});

function fixture({ status = 200, body = { id: 123 }, blockedStorage = false } = {}) {
  const calls = [];
  let dump = JSON.stringify({ old: { name: ".ROBLOSECURITY", value: "old", domain: "roblox.com" } });
  const controller = {
    cookieUpdatedAt: 1,
    cookieJar: { dump: () => dump, load: raw => { dump = raw; } },
    async loadSavedCookies() { calls.push("load"); },
    applyCookieSyncEntries(entries) { calls.push(entries); dump = JSON.stringify(entries); },
    async persistCookies() { calls.push("persist"); if (!blockedStorage) this.cookieUpdatedAt++; },
    async propagateCookieSync(entries) { calls.push(entries); }
  };
  const transport = { async request(url, method, data, headers) {
    calls.push({ url: url.href, method, data, headers });
    return { status, body: JSON.stringify(body) };
  }};
  const storage = { removeItem(key) { calls.push(key); } };
  return { calls, controller, transport, storage };
}

test("cookie input accepts a value or assignment and rejects header injection", () => {
  assert.equal(normalizeSession("  " + value + "  "), value);
  assert.equal(normalizeSession(".ROBLOSECURITY=" + value), value);
  for (const raw of ["", "invalid", value + "; other=1", value + "\r\nCookie: other=1", "x".repeat(17000)]) {
    assert.throws(() => normalizeSession(raw), /complete .ROBLOSECURITY/);
  }
});

test("validates directly with Roblox before persisting and synchronizing the session", async () => {
  const f = fixture();
  await applySession(f.controller, f.transport, value, f.storage);
  assert.deepEqual(f.calls[0], {
    url: "https://users.roblox.com/v1/users/authenticated", method: "GET", data: null,
    headers: [["Cookie", ".ROBLOSECURITY=" + value]]
  });
  const entries = f.calls[2];
  assert.equal(entries[0].url, "https://www.roblox.com/");
  assert.match(entries[0].cookie, /Domain=\.roblox.com; Path=\/; Secure; HttpOnly/);
  assert.deepEqual(f.calls.slice(3), ["persist", entries, "blox.manual"]);
});

test("rejected or invalid sessions leave the previous account untouched and never echo secrets", async () => {
  for (const options of [{ status: 401 }, { body: {} }]) {
    const f = fixture(options);
    await assert.rejects(applySession(f.controller, f.transport, value, f.storage), error => {
      assert.doesNotMatch(error.message, /test-session-fixture/);
      return /Could not verify/.test(error.message);
    });
    assert.equal(f.calls.length, 1);
  }
  const f = fixture();
  f.transport.request = async () => { throw new Error(value); };
  await assert.rejects(applySession(f.controller, f.transport, value, f.storage), /Could not verify/);
  assert.equal(f.calls.length, 0);
});

test("unavailable browser and blocked site storage do not report a successful sign-in", async () => {
  await assert.rejects(applySession(null, null, value), /still starting/);
  const f = fixture({ blockedStorage: true });
  const previous = f.controller.cookieJar.dump();
  await assert.rejects(applySession(f.controller, f.transport, value, f.storage), /Could not save/);
  assert.equal(f.controller.cookieJar.dump(), previous);
  assert.ok(!f.calls.includes("blox.manual"));
});

test("switching to normal login cancels cookie validation before it can save a late response", async () => {
  const f = fixture();
  let complete;
  f.transport.request = () => new Promise(resolve => { complete = resolve; });
  const attempt = new AbortController();
  const pending = applySession(f.controller, f.transport, value, f.storage, { signal: attempt.signal });
  attempt.abort();
  await assert.rejects(pending, { name: "AbortError" });
  complete({ status: 200, body: JSON.stringify({ id: 123 }) });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.calls, []);
});

test("the Vercel handler serves the browser sign-in module with HEAD support", async () => {
  const response = await handler.fetch(new Request("https://example.com/session.js"));
  assert.equal(response.status, 200);
  assert.match(response.headers.get("Content-Type"), /javascript/);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.match(await response.text(), /installSessionUI/);
  assert.equal((await handler.fetch(new Request("https://example.com/session.js", { method: "HEAD" }))).body, null);
});
