import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import { parseBatch, runBatch } from "../src/tester/probe.js";

const options = { pageURL: "https://tester.example/wisp-tester/", mode: "greeting" };
const greeting = Uint8Array.of(3, 0, 0, 0, 0, 128, 0, 0, 0).buffer;

test("bulk entries preserve line numbers, alternate paths and mode-specific normalization", () => {
  const text = [
    "  relay.example ", "", "https://relay.example/", "wss://relay.example/wisp/",
    "ws://relay.example/wisp", "invalid url", "wss://relay.example/wisp/?key=value",
    "/wisp/", "  ", "wss://tester.example/wisp/"
  ].join("\r\n");
  const { entries, duplicates } = parseBatch(text, { ...options, mode: "scramjet" });
  assert.equal(duplicates, 3);
  assert.deepEqual(entries.map(e => e.line), [1, 4, 6, 7, 8]);
  assert.deepEqual(entries[0].urls, ["wss://relay.example/wisp/", "wss://relay.example/"]);
  assert.deepEqual(entries[1].urls, ["wss://relay.example/wisp/"]);
  assert.equal(entries[2].state, "invalid");
  assert.match(entries[3].error, /query/);
  assert.deepEqual(entries[4].urls, ["wss://tester.example/wisp/"]);
  const exact = parseBatch(text, options);
  assert.equal(exact.duplicates, 2);
  assert.deepEqual(exact.entries[2].urls, ["ws://relay.example/wisp"]);
  assert.deepEqual(exact.entries[4].urls, ["wss://relay.example/wisp/?key=value"]);
  assert.deepEqual(parseBatch("\r\n \n\t", options), { entries: [], duplicates: 0 });
});

function controlSockets(t) {
  const sockets = [];
  const original = globalThis.WebSocket;
  t.after(() => { globalThis.WebSocket = original; });
  globalThis.WebSocket = class {
    constructor(url) {
      this.url = url;
      sockets.push(this);
    }
    close() { this.closed = true; }
    async reply(data = greeting) {
      this.onopen();
      this.onmessage({ data });
      await setImmediate();
    }
  };
  return sockets;
}

test("bulk ranks update live by elapsed milliseconds, excluding wait time and fast failures", async t => {
  const sockets = controlSockets(t);
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const { entries } = parseBatch("/first\n/second\n/third\n/fourth\n/fifth\ninvalid url", options);
  const updates = [];
  const pending = runBatch(entries, {
    ...options,
    onUpdate(entry, ranked) {
      if (entry.state === "passed") updates.push(ranked.map(item => item.line));
    }
  });
  assert.equal(sockets.length, 3);
  now = 2;
  await sockets[2].reply("hello");
  assert.equal(sockets.length, 4);
  now = 100;
  await sockets[1].reply();
  assert.equal(sockets.length, 5);
  now = 102;
  await sockets[3].reply();
  now = 105;
  await sockets[4].reply();
  now = 1200;
  await sockets[0].reply();
  const ranked = await pending;
  assert.deepEqual(updates, [[2], [2, 4], [5, 2, 4], [5, 2, 4, 1]]);
  assert.deepEqual(ranked.map(item => item.check.elapsed), [5, 100, 100, 1200]);
  assert.equal(entries[2].state, "failed");
  assert.equal(entries[5].state, "invalid");
  assert.ok(sockets.every(socket => socket.closed));
});

test("bulk Scramjet results require verified HTTPS and include transport time", async t => {
  const sockets = controlSockets(t);
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const original = globalThis.Worker;
  t.after(() => {
    if (original === undefined) delete globalThis.Worker;
    else globalThis.Worker = original;
  });
  const workers = [];
  globalThis.Worker = class {
    postMessage(url) {
      this.url = url;
      workers.push(this);
      this.onmessage({ data: { stage: "request" } });
    }
    terminate() { this.closed = true; }
  };
  const full = { ...options, mode: "scramjet" };
  const { entries } = parseBatch("/quick-greeting\n/quick-https\n/login-page", full);
  const pending = runBatch(entries, full);
  for (const socket of sockets) {
    now += 1;
    await socket.reply();
  }
  assert.ok(entries.every(entry => entry.state === "scramjet"));
  assert.deepEqual(workers.map(worker => worker.url), entries.map(entry => entry.urls[0]));
  now = 5;
  workers[2].onmessage({ data: { status: "unexpected", http: 200 } });
  await setImmediate();
  now = 90;
  workers[1].onmessage({ data: { status: "passed", http: 200 } });
  await setImmediate();
  now = 420;
  workers[0].onmessage({ data: { status: "passed", http: 200 } });
  const ranked = await pending;
  assert.deepEqual(ranked.map(e => [e.line, e.check.elapsed]), [[2, 90], [1, 420]]);
  assert.equal(entries[2].state, "failed");
  assert.ok(workers.every(worker => worker.closed));
});

test("cancelling keeps completed checks, closes active sockets and never starts queued entries", async t => {
  const sockets = controlSockets(t);
  const controller = new AbortController();
  const { entries } = parseBatch("/one\n/two\n/three\n/four\n/five", options);
  const pending = runBatch(entries, { ...options, signal: controller.signal });
  await sockets[0].reply();
  controller.abort();
  const ranked = await pending;
  assert.equal(sockets.length, 4);
  assert.ok(sockets.every(socket => socket.closed));
  assert.deepEqual(ranked, [entries[0]]);
  assert.deepEqual(entries.map(e => e.state), ["passed", "cancelled", "cancelled", "cancelled", "cancelled"]);
});
