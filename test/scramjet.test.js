import assert from "node:assert/strict";
import { test } from "node:test";
import { checkScramjet, requestScramjetScript, scramjetEndpoints } from "../src/tester/probe.js";

const page = "https://preview.example/wisp-tester/";

test("Scramjet uses the same-origin Wisp path and normalizes custom endpoints", () => {
  assert.deepEqual(scramjetEndpoints("/wisp/", page), ["wss://preview.example/wisp/"]);
  assert.deepEqual(scramjetEndpoints("ws://test.example:8020/custom", page), ["wss://test.example:8020/custom/"]);
  assert.deepEqual(scramjetEndpoints("http://localhost:8787", "http://localhost:8787/wisp-tester/"),
    ["ws://localhost:8787/wisp/", "ws://localhost:8787/"]);
  assert.throws(() => scramjetEndpoints("wss://host/relay/?key=123", page), /Greeting only/);
});

test("Scramjet uses the transport for the fixed script and checks its contents", async () => {
  const script = 'importScripts(new URL("assets/prox/sw.js", self.location).href);';
  for (const [http, text, status] of [
    [200, script, "passed"],
    [200, "<title>Sign in</title>", "unexpected"],
    [200, "", "unexpected"],
    [403, script, "http"],
    [302, "", "http"]
  ]) {
    const transport = {
      async request(url, ...args) {
        assert.equal(url.href, "https://cdn.jsdelivr.net/gh/hiwa1do/scramjet-browser@main/x7q2.js");
        assert.deepEqual(args, ["GET", null, [], undefined]);
        return new Response(text, { status: http });
      }
    };
    assert.deepEqual(await requestScramjetScript(transport), { status, http });
  }
});

test("Scramjet cleans up its worker on completion, failure, timeout and cancellation", async t => {
  const target = "wss://relay.example/wisp/";
  const original = globalThis.Worker;
  t.after(() => {
    if (original === undefined) delete globalThis.Worker;
    else globalThis.Worker = original;
  });
  let worker;
  globalThis.Worker = class {
    constructor(path, options) {
      worker = this;
      assert.match(path.pathname, /scramjet\.js$/);
      assert.equal(options.type, "module");
    }
    postMessage(url) { this.url = url; }
    terminate() { this.closed = true; }
  };

  const success = checkScramjet(target);
  assert.equal(worker.url, target);
  worker.onmessage({ data: { stage: "request" } });
  worker.onmessage({ data: { status: "passed", http: 200 } });
  assert.equal((await success).status, "passed");
  assert.ok(worker.closed);

  const failed = checkScramjet(target);
  worker.onerror();
  assert.equal((await failed).status, "unavailable");
  assert.ok(worker.closed);

  const timed = checkScramjet(target, { timeout: 30 });
  worker.onmessage({ data: { stage: "request" } });
  const result = await timed;
  assert.equal(result.status, "timeout");
  assert.equal(result.stage, "request");
  assert.ok(worker.closed);

  const controller = new AbortController();
  const cancelled = checkScramjet(target, { signal: controller.signal });
  controller.abort();
  assert.equal((await cancelled).status, "cancelled");
  assert.ok(worker.closed);
});
