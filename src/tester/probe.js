// A site address uses Webblox's default route. An explicit WebSocket URL can
// point to a relay at the root instead.
export function endpointsFor(input, base) {
  const value = input.trim();
  if (!value) throw new Error("Enter a server URL.");
  if (/[\s\\]/.test(value) || value.includes("#")) {
    throw new Error("Remove spaces, backslashes and URL fragments.");
  }

  let url;
  try {
    if (value.startsWith("/")) {
      url = new URL(value, base);
    } else if (/^[a-z][\w+.-]*:\/\//i.test(value)) {
      url = new URL(value);
    } else {
      if (/^(https?|wss?):/i.test(value)) throw new Error();
      url = new URL("https://" + value);
      if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
        url.protocol = "http:";
      }
    }
  } catch {
    throw new Error("Enter a valid URL such as wss://example.com/wisp/.");
  }

  if (!["http:", "https:", "ws:", "wss:"].includes(url.protocol) || !url.hostname) {
    throw new Error("Use an HTTP, HTTPS, WS or WSS address.");
  }
  if (url.username || url.password) throw new Error("Remove credentials from the URL.");

  if (url.protocol === "http:" || url.protocol === "https:") {
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    if (url.pathname === "/" && !url.search) {
      return [new URL("/wisp/", url).href, url.href];
    }
    if (url.pathname === "/wisp") url.pathname = "/wisp/";
  }
  return [url.href];
}

export function endpointFor(input, base) {
  return endpointsFor(input, base)[0];
}

// Only accept complete, binary stream-zero greetings. No CONNECT packet is sent.
export function readGreeting(data) {
  if (!(data instanceof ArrayBuffer) || data.byteLength < 5) return null;
  const view = new DataView(data);
  if (view.getUint32(1, true) !== 0) return null;
  const type = view.getUint8(0);
  if (type === 0x03 && view.byteLength === 9) {
    return { version: "v1", queue: view.getUint32(5, true) };
  }
  if (type !== 0x05 || view.byteLength < 7 || view.getUint8(5) !== 2) return null;

  // INFO extensions have a one-byte ID and a little-endian payload length.
  let extensions = 0;
  for (let offset = 7; offset < view.byteLength; extensions++) {
    if (offset + 5 > view.byteLength) return null;
    offset += 5 + view.getUint32(offset + 1, true);
    if (offset > view.byteLength) return null;
  }
  return { version: "v2." + view.getUint8(6), extensions };
}

// Keep the socket, timeout and event handlers local to one attempt. A late
// close from a timed-out upgrade must not cancel the next handshake.
function tryHandshake(url, protocol, { signal, timeout, onOpen }) {
  return new Promise(resolve => {
    const start = performance.now();
    let socket;
    let opened = false;
    let done = false;
    const timer = setTimeout(() => finish("timeout"), timeout);
    const cancel = () => finish("cancelled");

    function finish(status, greeting) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      if (socket) {
        socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
        socket.close();
      }
      resolve({ url, protocol, status, opened, greeting, elapsed: Math.round(performance.now() - start) });
    }

    if (signal?.aborted) return cancel();
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      socket = protocol ? new WebSocket(url, protocol) : new WebSocket(url);
    } catch {
      finish("blocked");
      return;
    }
    socket.binaryType = "arraybuffer";
    socket.onopen = () => {
      opened = true;
      onOpen?.();
    };
    socket.onmessage = event => {
      const greeting = readGreeting(event.data);
      finish(greeting ? "detected" : "invalid", greeting);
    };
    socket.onerror = socket.onclose = () => finish(opened ? "closed" : "failed");
  });
}

async function checkListener(signal) {
  const start = performance.now();
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, 5000);
  signal?.addEventListener("abort", abort, { once: true });
  let greeting;
  try {
    const response = await fetch("/wisp-tester/self-check", {
      signal: controller.signal, cache: "no-store", redirect: "error", mode: "same-origin"
    });
    if (response.ok && response.headers.get("content-type") === "application/octet-stream") {
      greeting = readGreeting(await response.arrayBuffer());
    }
  } catch {
    // A blocked HTTP check cannot tell us whether the direct WebSocket works.
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
  return {
    local: true, greeting, status: greeting ? "detected" : "unverified",
    elapsed: Math.round(performance.now() - start)
  };
}

export async function checkWisp(target, {
  signal, timeout = 15000, onOpen, onAttempt, pageURL, onLocalGreeting
} = {}) {
  const urls = Array.isArray(target) ? target : [target];
  const attempts = [];
  const ownRelay = pageURL && endpointFor("/wisp/", pageURL);
  let listener;
  // Webblox uses an ordinary WebSocket. Only request the optional v2
  // subprotocol if the ordinary connection gets no usable response.
  for (const protocol of [null, "wisp-v2"]) {
    for (const url of urls) {
      if (protocol && attempts.some(a => a.url === url && a.status === "invalid")) continue;
      if (!signal?.aborted) onAttempt?.(url, protocol);
      // Only the exact same-origin /wisp/ route can be checked internally.
      // Keep the browser result authoritative for every other URL.
      if (!protocol && url === ownRelay && !signal?.aborted) {
        listener = checkListener(signal).then(result => {
          if (result.greeting && !signal?.aborted && !attempts.length) onLocalGreeting?.(result.greeting);
          return result;
        });
      }
      const result = await tryHandshake(url, protocol, { signal, timeout, onOpen });
      attempts.push(result);
      if (result.status === "detected" || result.status === "cancelled") {
        return { ...result, attempts };
      }
      if (listener) {
        const local = await listener;
        if (signal?.aborted) return { status: "cancelled", attempts };
        attempts.push(local);
        if (local.greeting) return { ...result, localGreeting: local.greeting, attempts };
        listener = null;
      }
      if (result.status === "blocked") return { ...result, attempts };
    }
  }

  // Report the most informative reply even if a later attempt failed.
  const best = attempts.find(a => a.status === "invalid") ??
    attempts.find(a => a.opened) ?? attempts.find(a => a.status === "timeout") ?? attempts[0];
  return { ...best, attempts };
}

// The Scramjet client in Webblox normalizes paths to a trailing slash.
export function scramjetEndpoints(input, base) {
  return endpointsFor(input, base).map(endpoint => {
    const url = new URL(endpoint);
    if (url.search) throw new Error("Scramjet needs an endpoint without a query. Choose Greeting only to test this URL unchanged.");
    if (new URL(base).protocol === "https:") url.protocol = "wss:";
    if (!url.pathname.endsWith("/")) url.pathname += "/";
    return url.href;
  });
}

const scramjetRepo = "/gh/hiwa1do/scramjet-browser@main";

export async function requestScramjetScript(transport) {
  const script = new URL(scramjetRepo + "/x7q2.js", "https://cdn.jsdelivr.net");
  const response = await transport.request(script, "GET", null, [], undefined);
  const http = response.status;
  if (http !== 200) return { status: "http", http };

  // Check the fixed asset as text so a login or block page cannot pass on status alone.
  const text = await new Response(response.body).text();
  const valid = text.includes("importScripts(") && text.includes("assets/prox/sw.js");
  return { status: valid ? "passed" : "unexpected", http };
}

export async function createScramjetTransport(url) {
  const mod = await import(scramjetRepo + "/assets/prox/index.mjs");
  const Libcurl = mod.default || mod.LibcurlClient;
  const transport = new Libcurl({ wisp: url, websocket: url });
  await transport.init();
  return transport;
}

export function checkScramjet(url, { signal, timeout = 15000, onRequest } = {}) {
  return new Promise(resolve => {
    const start = performance.now();
    let worker;
    let stage = "loading";
    const cancel = () => finish("cancelled");
    const timer = setTimeout(() => finish("timeout"), timeout);

    function finish(status, http) {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      if (worker) {
        worker.onmessage = worker.onerror = null;
        worker.terminate();
      }
      resolve({ url, status, http, stage, elapsed: Math.round(performance.now() - start) });
    }

    if (signal?.aborted) return cancel();
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      worker = new Worker(new URL("./scramjet.js", import.meta.url), { type: "module" });
      worker.onerror = () => finish(stage === "loading" ? "unavailable" : "failed");
      worker.onmessage = ({ data }) => {
        if (data.stage === "request") {
          stage = "request";
          onRequest?.();
        } else {
          finish(data.status, data.http);
        }
      };
      worker.postMessage(url);
    } catch {
      finish("unavailable");
    }
  });
}

// Both views time the entire selected check, starting only when a slot is free.
export async function checkEndpoint(urls, options) {
  const start = performance.now();
  const result = await checkWisp(urls, options);
  let transport;
  if (result.status === "detected" && options.mode === "scramjet") {
    options.onLoading?.(result.greeting);
    transport = await checkScramjet(result.url, {
      ...options,
      onRequest: () => options.onRequest?.(result.greeting)
    });
  }
  return {
    result, transport,
    elapsed: Math.round(performance.now() - start),
    passed: transport ? transport.status === "passed" : result.status === "detected",
    cancelled: result.status === "cancelled" || transport?.status === "cancelled"
  };
}

export function parseBatch(text, { pageURL, mode }) {
  const normalize = mode === "scramjet" ? scramjetEndpoints : endpointsFor;
  const entries = [];
  const seen = new Set();
  let duplicates = 0;
  for (const [index, raw] of text.split(/\r\n?|\n/).entries()) {
    const value = raw.trim();
    if (!value) continue;
    const line = index + 1;
    try {
      const urls = normalize(value, pageURL);
      // A website with a root fallback and an explicit /wisp/ URL are distinct checks.
      const key = urls.join("\n");
      if (seen.has(key)) {
        duplicates++;
        continue;
      }
      seen.add(key);
      entries.push({ line, urls, state: "queued" });
    } catch (error) {
      entries.push({ line, error: error.message, state: "invalid" });
    }
  }
  return { entries, duplicates };
}

// Limit simultaneous sockets and WebAssembly sessions. Only verified checks
// enter the ranking, so a fast connection refusal can never take first place.
export async function runBatch(entries, { onUpdate, ...options }) {
  const ranked = [];
  const queue = entries.filter(entry => !entry.error).values();
  function update(entry, state) {
    entry.state = state;
    onUpdate?.(entry, ranked);
  }
  async function runNext() {
    while (!options.signal?.aborted) {
      const { value: entry, done } = queue.next();
      if (done) return;
      update(entry, "checking");
      try {
        entry.check = await checkEndpoint(entry.urls, {
          ...options, onLoading: () => update(entry, "scramjet")
        });
      } catch {
        update(entry, options.signal?.aborted ? "cancelled" : "failed");
        continue;
      }
      if (entry.check.passed) {
        ranked.push(entry);
        ranked.sort((a, b) => a.check.elapsed - b.check.elapsed || a.line - b.line);
        update(entry, "passed");
      } else {
        update(entry, entry.check.cancelled ? "cancelled" : "failed");
      }
    }
  }
  await Promise.all([runNext(), runNext(), runNext()]);
  for (const entry of queue) update(entry, "cancelled");
  return ranked;
}
