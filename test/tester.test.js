import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { WebSocketServer } from "ws";
import { checkWisp, endpointFor, endpointsFor, readGreeting } from "../src/tester/probe.js";

const bytes = (...values) => Uint8Array.from(values).buffer;
const v1 = bytes(3, 0, 0, 0, 0, 128, 0, 0, 0);
const v2 = bytes(5, 0, 0, 0, 0, 2, 1, 1, 0, 0, 0, 0, 4, 2, 0, 0, 0, 72, 105);

test("site addresses default to /wisp/ and explicit socket URLs keep their route", () => {
  for (const [input, expected] of [
    ["  example.com  ", "wss://example.com/wisp/"],
    ["https://example.com/", "wss://example.com/wisp/"],
    ["http://example.com:8080/wisp", "ws://example.com:8080/wisp/"],
    ["wss://relay.example/", "wss://relay.example/"],
    ["ws://host:9000/socket?key=123", "ws://host:9000/socket?key=123"],
    ["https://host/path/?a=b", "wss://host/path/?a=b"],
    ["[::1]:8787", "ws://[::1]:8787/wisp/"],
    ["localhost:8787", "ws://localhost:8787/wisp/"],
    ["/wisp/", "wss://preview.example/wisp/"]
  ]) assert.equal(endpointFor(input, "https://preview.example/wisp-tester/"), expected);
});

test("invalid, unsupported, and credentialed URLs are rejected before connecting", () => {
  for (const input of ["", "not a url", "ftp://host", "ws://", "wss:/foo", "wss://host:70000", "ws://user:pw@example.com/", "https://host/#path"]) {
    assert.throws(() => endpointFor(input), undefined, input);
  }
});

test("only an unqualified site address falls back to the root", () => {
  assert.deepEqual(endpointsFor("example.com"), ["wss://example.com/wisp/", "wss://example.com/"]);
  assert.deepEqual(endpointsFor("https://host/?key=123"), ["wss://host/?key=123"]);
  assert.deepEqual(endpointsFor("https://host/custom/"), ["wss://host/custom/"]);
  assert.deepEqual(endpointsFor("wss://host/"), ["wss://host/"]);
  assert.deepEqual(endpointsFor("wss://host/wisp"), ["wss://host/wisp"]);
});

test("parses complete Wisp v1 and v2 greetings on stream zero only", () => {
  assert.deepEqual(readGreeting(v1), { version: "v1", queue: 128 });
  assert.deepEqual(readGreeting(bytes(3, 0, 0, 0, 0, 1, 2, 0, 0)), { version: "v1", queue: 513 });
  assert.deepEqual(readGreeting(v2), { version: "v2.1", extensions: 2 });
  assert.deepEqual(readGreeting(bytes(5, 0, 0, 0, 0, 2, 0)), { version: "v2.0", extensions: 0 });

  for (const invalid of [
    "hello", bytes(), bytes(3, 0, 0), v1.slice(0, 8),
    bytes(3, 0, 0, 0, 0, 128, 0, 0, 0, 1),
    bytes(3, 1, 0, 0, 0, 128, 0, 0, 0),
    bytes(4, 0, 0, 0, 0, 2),
    bytes(5, 0, 0, 0, 0, 3, 0),
    bytes(5, 1, 0, 0, 0, 2, 1),
    v2.slice(0, 9), v2.slice(0, -1)
  ]) assert.equal(readGreeting(invalid), null);
});

async function fixture(t, respond, options = {}) {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0, ...options });
  t.after(() => {
    for (const socket of server.clients) socket.terminate();
    server.close();
  });
  server.on("connection", respond);
  await once(server, "listening");
  return "ws://127.0.0.1:" + server.address().port + "/wisp/";
}

test("a Wisp greeting succeeds and the tester closes without sending data", async t => {
  const sent = [];
  let closed;
  const url = await fixture(t, socket => {
    closed = once(socket, "close");
    socket.on("message", data => sent.push(data));
    socket.send(v2);
  });
  const result = await checkWisp(url);
  assert.equal(result.status, "detected");
  assert.equal(result.opened, true);
  assert.equal(result.greeting.version, "v2.1");
  assert.ok(result.elapsed >= 0);
  await closed;
  assert.deepEqual(sent, []);
});

test("a v1 server receives the same plain handshake as Webblox, with no second request", async t => {
  const attempts = [];
  const url = await fixture(t, socket => socket.send(v1), {
    verifyClient({ req }, accept) {
      const protocol = req.headers["sec-websocket-protocol"];
      attempts.push(protocol);
      accept(!protocol, 400);
    }
  });
  const result = await checkWisp(url);
  assert.equal(result.status, "detected");
  assert.equal(result.greeting.version, "v1");
  assert.deepEqual(attempts, [undefined]);
});

test("a stalled upgrade cannot use up the v2 fallback's timeout", async t => {
  const url = await fixture(t, socket => socket.send(v2), {
    verifyClient({ req }, accept) {
      if (req.headers["sec-websocket-protocol"] === "wisp-v2") accept(true);
      else req.socket.setTimeout(1500, () => req.socket.destroy());
    }
  });
  const result = await checkWisp(url, { timeout: 250 });
  assert.equal(result.status, "detected");
  assert.equal(result.greeting.version, "v2.1");
  assert.deepEqual(result.attempts.map(a => a.status), ["timeout", "detected"]);
  assert.equal(result.attempts[0].opened, false);
});

test("a relay served at the site root is detected and the matching URL is returned", async t => {
  const url = await fixture(t, (socket, req) => {
    if (req.url === "/") socket.send(v1);
    else socket.close();
  });
  const site = new URL(url).origin.replace("ws:", "http:");
  const result = await checkWisp(endpointsFor(site));
  assert.equal(result.status, "detected");
  assert.equal(result.url, new URL("/", url).href);
  assert.deepEqual(result.attempts.map(a => a.status), ["closed", "detected"]);
});

test("an open WebSocket alone is insufficient to indicate Wisp", async t => {
  const url = await fixture(t, socket => socket.send("welcome"));
  const result = await checkWisp(url);
  assert.equal(result.status, "invalid");
  assert.equal(result.opened, true);
  assert.equal(result.greeting, null);
});

test("distinguishes a rejected upgrade from an early close", async t => {
  const rejected = await fixture(t, () => {}, { verifyClient: () => false });
  const closed = await fixture(t, socket => socket.close());
  assert.equal((await checkWisp(rejected)).status, "failed");
  assert.equal((await checkWisp(closed)).status, "closed");
});

test("silent sockets time out or can be cancelled", async t => {
  const url = await fixture(t, () => {});
  const result = await checkWisp(url, { timeout: 200 });
  assert.equal(result.status, "timeout");
  assert.equal(result.opened, true);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const { signal } = controller;
  assert.equal((await checkWisp(url, { signal, onOpen: cancel })).status, "cancelled");
  assert.equal((await checkWisp(url, { signal })).status, "cancelled");
});

test("a failed browser connection and a working local relay are reported separately", async t => {
  const url = await fixture(t, () => {}, { verifyClient: (_, accept) => accept(false, 403) });
  const pageURL = new URL("/wisp-tester/", url.replace("ws:", "http:")).href;
  const check = t.mock.method(globalThis, "fetch", async route => {
    assert.equal(route, "/wisp-tester/self-check");
    return new Response(v1, { headers: { "Content-Type": "application/octet-stream" } });
  });
  const result = await checkWisp(url, { pageURL });
  assert.equal(check.mock.callCount(), 1);
  assert.equal(result.status, "failed");
  assert.equal(result.opened, false);
  assert.equal(result.greeting, undefined);
  assert.deepEqual(result.localGreeting, { version: "v1", queue: 128 });
  assert.deepEqual(result.attempts.map(a => a.status), ["failed", "detected"]);
});

test("external hosts, other paths and query-specific relays never use the internal check", async t => {
  const url = await fixture(t, socket => socket.send("not Wisp"));
  const pageURL = new URL("/wisp-tester/", url.replace("ws:", "http:")).href;
  const check = t.mock.method(globalThis, "fetch", async () => new Response(v1));
  for (const [target, page] of [
    [url, "https://another.example/wisp-tester/"],
    [url + "?test=1", pageURL],
    [url + "other", pageURL]
  ]) {
    const result = await checkWisp(target, { pageURL: page });
    assert.equal(result.status, "invalid");
    assert.equal(result.localGreeting, undefined);
  }
  assert.equal(check.mock.callCount(), 0);
});

test("an HTML sign-in page or invalid packet cannot be mistaken for server confirmation", async t => {
  const url = await fixture(t, socket => socket.send("text"));
  const pageURL = new URL("/wisp-tester/", url.replace("ws:", "http:")).href;
  for (const response of [
    new Response("Access port", { headers: { "Content-Type": "text/html" } }),
    new Response(bytes(3, 0, 0), { headers: { "Content-Type": "application/octet-stream" } })
  ]) {
    const check = t.mock.method(globalThis, "fetch", async () => response);
    const result = await checkWisp(url, { pageURL });
    assert.equal(result.status, "invalid");
    assert.equal(result.localGreeting, undefined);
    assert.equal(result.attempts[1].status, "unverified");
    check.mock.restore();
  }
});
