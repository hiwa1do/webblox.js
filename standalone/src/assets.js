import { readFile, mkdir, stat, rename, rm, writeFile } from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { resolve, join, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

const root = fileURLToPath(new URL("../", import.meta.url));
const lock = JSON.parse(await readFile(new URL("../assets.lock.json", import.meta.url)));
const allowedAssets = new Set(lock.assets.map(asset => asset.path));
const VERSION_URL = "https://clientsettings.roblox.com/v2/client-version/WebClientApp";
const types = { ".js": "application/javascript", ".mjs": "application/javascript",
  ".html": "text/html; charset=utf-8", ".css": "text/css", ".wasm": "application/wasm",
  ".json": "application/json", ".svg": "image/svg+xml", ".txt": "text/plain" };

function safePath(path) {
  if (!path || path.includes("\\") || /[\x00-\x1f]/.test(path) ||
      path.split("/").some(part => !part || part === "." || part === "..")) throw new Error("Invalid asset path");
  return path;
}
export async function serveFile(file, options = {}) {
  const info = await stat(file);
  if (!info.isFile()) return new Response("Not found", { status: 404 });
  const headers = new Headers({ "Content-Type": types[extname(file)] || "application/octet-stream",
    "Accept-Ranges": "bytes", "Last-Modified": info.mtime.toUTCString(),
    ETag: `W/"${info.size}-${Math.floor(info.mtimeMs)}"`, "Cache-Control": "no-cache" });
  const requestHeaders = new Headers(options.headers);
  if (requestHeaders.get("If-None-Match") === headers.get("ETag")) return new Response(null, { status: 304, headers });
  let start = 0, end = info.size - 1, status = 200;
  const range = requestHeaders.get("Range");
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match || (!match[1] && !match[2])) {
      return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${info.size}` } });
    }
    if (match[1]) {
      start = Number(match[1]);
      if (match[2]) end = Math.min(Number(match[2]), end);
    } else start = Math.max(0, info.size - Number(match[2]));
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= info.size) {
      return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${info.size}` } });
    }
    status = 206;
    headers.set("Content-Range", `bytes ${start}-${end}/${info.size}`);
  }
  headers.set("Content-Length", String(Math.max(0, end - start + 1)));
  const body = options.method === "HEAD" || !info.size ? null : Readable.toWeb(createReadStream(file, { start, end }));
  return new Response(body, { status, headers });
}

export function createAssetFetch({ vendorRoot = join(root, "vendor"),
  cacheRoot = process.env.CACHE_DIR ? resolve(process.env.CACHE_DIR) : join(root, "data"),
  remoteFetch = (...args) => globalThis.fetch(...args) } = {}) {
  const pending = new Map();
  async function once(key, callback) {
    if (!pending.has(key)) pending.set(key, callback().finally(() => pending.delete(key)));
    return pending.get(key);
  }
  return async function assetFetch(target, options = {}) {
    const raw = String(target);
    if (raw.startsWith("asset:")) {
      const name = safePath(raw.slice(6).split("?", 1)[0]);
      if (!allowedAssets.has(name)) return new Response("Not found", { status: 404 });
      // The upstream stubs have CDN fallbacks; a self-hosted worker uses only
      // its local runtime. The original verified vendor files remain intact.
      if (["scramjet/sw.js", "scramjet/x7q2.js", "scramjet/assets/prox/sw-app.js"].includes(name)) {
        return new Response(options.method === "HEAD" ? null : 'importScripts("/assets/prox/sw.js");\n', {
          headers: { "Content-Type": "application/javascript", "Cache-Control": "no-cache" }
        });
      }
      if (name === "scramjet/assets/prox/sw.js") {
        try {
          const source = await readFile(join(vendorRoot, name), "utf8");
          const start = source.indexOf("var readyClients");
          if (start < 0) throw new Error("Unsupported local Scramjet service worker");
          return new Response(options.method === "HEAD" ? null :
            'importScripts("/assets/prox/fks12s.js");\n' + source.slice(start), {
              headers: { "Content-Type": "application/javascript", "Cache-Control": "no-cache" }
            });
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
          return new Response("Local assets are missing. Run npm run setup.", { status: 503 });
        }
      }
      try { return await serveFile(join(vendorRoot, name), options); }
      catch (error) {
        if (error.code !== "ENOENT") throw error;
        return new Response("Local assets are missing. Run npm run setup in standalone/.", { status: 503 });
      }
    }
    if (raw === VERSION_URL) {
      const file = join(cacheRoot, "engine-version.json");
      const content = await once("version", async () => {
        try { return await readFile(file, "utf8"); } catch (error) { if (error.code !== "ENOENT") throw error; }
        const response = await remoteFetch(raw, { signal: AbortSignal.timeout(15000) });
        if (!response.ok) throw new Error("Could not fetch Roblox engine version");
        const text = await response.text();
        if (!/^version-[a-z\d-]+$/i.test(JSON.parse(text).clientVersionUpload)) throw new Error("Invalid Roblox engine version");
        await mkdir(cacheRoot, { recursive: true });
        const temp = file + "." + randomUUID() + ".tmp";
        try { await writeFile(temp, text); await rename(temp, file); }
        finally { await rm(temp, { force: true }); }
        return text;
      });
      return new Response(content, { headers: { "Content-Type": "application/json" } });
    }
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.hostname !== "setup.rbxcdn.com") throw new Error("External application asset fetch is disabled");
    const match = /^\/(?:webclient\/)?(version-[a-z\d-]+?)(?:-RobloxWebClient)?\/(.+)$/i.exec(url.pathname);
    if (!match) throw new Error("Invalid Roblox engine URL");
    const [, version, encodedPath] = match;
    const filename = safePath(decodeURIComponent(encodedPath));
    const file = join(cacheRoot, "engine", version, filename);
    try { return await serveFile(file, options); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    if (options.method === "HEAD") return remoteFetch(raw, { ...options, signal: options.signal || AbortSignal.timeout(15000) });
    const result = await once(file, async () => {
      try { await stat(file); return; } catch (error) { if (error.code !== "ENOENT") throw error; }
      const headers = new Headers(options.headers);
      for (const name of ["Range", "If-None-Match", "If-Modified-Since"]) headers.delete(name);
      const response = await remoteFetch(raw, { ...options, method: "GET", headers,
        signal: options.signal || AbortSignal.timeout(120000) });
      if (response.status !== 200) { await response.body?.cancel(); return response.status; }
      await mkdir(join(file, ".."), { recursive: true });
      const temp = file + "." + randomUUID() + ".tmp";
      try {
        await pipeline(Readable.fromWeb(response.body), createWriteStream(temp, { flags: "wx" }));
        if (filename.startsWith("content/configs/") && filename.endsWith(".json")) {
          const config = JSON.parse(await readFile(temp, "utf8"));
          if (!config || typeof config !== "object" || Array.isArray(config) ||
              (filename.endsWith("/InExperiencePatchConfig.json") && (!config.LocalAssetURI || !config.LocalAssetHash))) {
            throw new Error("Invalid engine patch configuration");
          }
        }
        await rename(temp, file);
      } finally { await rm(temp, { force: true }); }
    });
    if (typeof result === "number") return new Response(null, { status: result });
    return serveFile(file, options);
  };
}

export const assetFetch = createAssetFetch();
