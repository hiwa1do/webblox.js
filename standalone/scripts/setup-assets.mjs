import { readFile, writeFile, mkdir, rename, rm } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";

const root = new URL("../", import.meta.url);
const lock = JSON.parse(await readFile(new URL("assets.lock.json", root)));
const check = process.argv.includes("--check");
let total = 0;
async function setup(asset) {
  const file = new URL("vendor/" + asset.path, root);
  const valid = bytes => bytes.length === asset.size &&
    createHash("sha256").update(bytes).digest("base64") === asset.sha256;
  try { if (valid(await readFile(file))) { total++; return; } } catch {}
  if (check) throw new Error("Missing or changed asset: " + asset.path + ". Run npm run setup.");
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    const temp = new URL(file.href + "." + randomUUID() + ".tmp");
    try {
      const response = await fetch(asset.url, { signal: AbortSignal.timeout(45000) });
      if (!response.ok) throw new Error("Download returned HTTP " + response.status);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (!valid(bytes)) throw new Error("Asset failed SHA-256 verification: " + asset.path);
      await mkdir(new URL("./", file), { recursive: true });
      await writeFile(temp, bytes, { flag: "wx" });
      await rename(temp, file);
      total++;
      return;
    } catch (error) { last = error; }
    finally { await rm(temp, { force: true }); }
  }
  throw last;
}
// Bound concurrency so setup also works on small hosts.
for (let offset = 0; offset < lock.assets.length; offset += 4) {
  const results = await Promise.allSettled(lock.assets.slice(offset, offset + 4).map(setup));
  const failure = results.find(result => result.status === "rejected");
  if (failure) throw failure.reason;
}
console.log(`Verified ${total} local assets (${lock.scramjetCommit.slice(0, 12)}, Epoxy ${lock.epoxyVersion}).`);
