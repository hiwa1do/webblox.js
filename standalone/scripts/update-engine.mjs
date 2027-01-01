import { mkdir, writeFile, rename, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

const dir = process.env.CACHE_DIR ? resolve(process.env.CACHE_DIR) : fileURLToPath(new URL("../data/", import.meta.url));
const response = await fetch("https://clientsettings.roblox.com/v2/client-version/WebClientApp", { signal: AbortSignal.timeout(15000) });
if (!response.ok) throw new Error("Roblox version request failed: " + response.status);
const content = await response.text();
const version = JSON.parse(content).clientVersionUpload;
if (!/^version-[a-z\d-]+$/i.test(version)) throw new Error("Invalid Roblox version");
await mkdir(dir, { recursive: true });
const temp = resolve(dir, randomUUID() + ".tmp");
try { await writeFile(temp, content); await rename(temp, resolve(dir, "engine-version.json")); }
finally { await rm(temp, { force: true }); }
console.log("Selected " + version + ". Restart the server; new engine files will be cached as requested.");
