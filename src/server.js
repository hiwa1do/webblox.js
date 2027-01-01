import { createServer } from "node:http";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import WebSocket, { WebSocketServer } from "ws";
import app from "../worker.js";
import { WispSession } from "./wisp.js";
import { readGreeting } from "./tester/probe.js";

function firstHeader(value) {
  return value?.split(",", 1)[0].trim();
}

function requestURL(req, publicOrigin) {
  if (!req.url.startsWith("/")) throw new Error("Invalid request target");
  if (publicOrigin) return new URL(publicOrigin + req.url);

  const forwarded = firstHeader(req.headers["x-forwarded-proto"])?.toLowerCase();
  const protocol = req.socket.encrypted || forwarded === "https" || forwarded === "wss"
    ? "https" : "http";
  const host = firstHeader(req.headers["x-forwarded-host"]) || req.headers.host;
  if (!host || /[\\/?#@\s]/.test(host)) throw new Error("Invalid host");
  return new URL(protocol + "://" + host + req.url);
}

function allowedOrigin(req, url, publicOrigin) {
  const origin = req.headers.origin;
  if (origin === url.origin) return true;

  // Some TLS terminators omit the original scheme on upgrades.
  if (!publicOrigin && url.protocol === "http:" && origin === "https://" + url.host) return true;

  const { CODESPACE_NAME, GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN } = process.env;
  if (!CODESPACE_NAME || !GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN) return false;
  const port = req.socket.localPort;
  const host = `${CODESPACE_NAME}-${port}.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}`;
  const external = "https://" + host;
  if (!publicOrigin && origin === external) return true;

  // Codespaces rewrites both Host and Origin to the internal HTTP address
  // on upgrades. Only accept that pair for this exact forwarded HTTPS site.
  const local = "localhost:" + port;
  const site = req.headers["sec-fetch-site"];
  return url.origin === external &&
    firstHeader(req.headers["x-forwarded-host"]) === host &&
    firstHeader(req.headers["x-forwarded-proto"]) === "https" &&
    req.headers.host === local && origin === "http://" + local &&
    (!site || site === "same-origin");
}

// Check the actual listener that received this request. Never use a supplied
// URL, Host or forwarding header to choose an outbound address.
function localGreeting({ localAddress, localPort }, publicOrigin) {
  const host = localAddress.includes(":") ? `[${localAddress}]` : localAddress;
  const address = `${host}:${localPort}`;
  return new Promise(resolve => {
    const client = new WebSocket(`ws://${address}/wisp/`, {
      origin: publicOrigin || "http://" + address,
      maxPayload: 4096,
      perMessageDeflate: false
    });
    client.binaryType = "arraybuffer";
    const timer = setTimeout(() => finish(null), 3000);
    function finish(packet) {
      clearTimeout(timer);
      resolve(packet);
      if (client.readyState < WebSocket.CLOSING) client.terminate();
    }
    client.once("message", (packet, binary) => {
      finish(binary && readGreeting(packet) ? Buffer.from(packet) : null);
    });
    client.once("error", () => finish(null));
    client.once("close", () => finish(null));
  });
}

export function createApp({ publicOrigin = process.env.PUBLIC_ORIGIN } = {}) {
  if (publicOrigin) {
    const url = new URL(publicOrigin);
    if (!["https:", "http:"].includes(url.protocol) || url.href !== url.origin + "/") {
      throw new Error("PUBLIC_ORIGIN must be an HTTP(S) origin without a path");
    }
    publicOrigin = url.origin;
  }
  const server = createServer(async (req, res) => {
    let request;
    try {
      request = new Request(requestURL(req, publicOrigin), { method: req.method, headers: req.headers });
    } catch {
      res.writeHead(400).end();
      return;
    }

    try {
      if (req.method === "GET" && req.url === "/wisp-tester/self-check") {
        const packet = await localGreeting(req.socket, publicOrigin);
        res.writeHead(packet ? 200 : 502, {
          "Content-Type": "application/octet-stream",
          "Cache-Control": "no-store",
          "Cross-Origin-Resource-Policy": "same-origin",
          "X-Content-Type-Options": "nosniff"
        }).end(packet);
        return;
      }
      const response = await app.fetch(request);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body) await pipeline(response.body, res);
      else res.end();
    } catch (error) {
      if (res.destroyed) return;
      console.error("Request failed", error);
      if (res.headersSent) res.destroy();
      else res.writeHead(502).end("Upstream request failed.");
    }
  });

  const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  server.on("upgrade", (req, socket, head) => {
    let url;
    try {
      url = requestURL(req, publicOrigin);
    } catch {
      socket.destroy();
      return;
    }
    if (url.pathname !== "/wisp/") {
      socket.end("HTTP/1.1 404 Not Found\r\n\r\n");
      return;
    }
    if (!allowedOrigin(req, url, publicOrigin)) {
      console.warn("Wisp rejected browser origin", req.headers.origin, "expected", url.origin);
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    sockets.handleUpgrade(req, socket, head, ws => new WispSession(ws).attach());
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const host = process.env.HOST || "127.0.0.1";
  const port = Number(process.env.PORT || 8787);
  const server = createApp();
  server.listen(port, host, () => {
    console.log(`Webblox listening on http://${host}:${server.address().port}`);
  });
}
