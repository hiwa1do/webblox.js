import { assetFetch } from "../src/assets.js";
const response = await assetFetch("https://clientsettings.roblox.com/v2/client-version/WebClientApp");
const { clientVersionUpload: version } = await response.json();
for (const file of ["WasmPlayer.js", "WebClient.js", "WebClient.wasm", "WebClient.fsindex.txt", "audio-processor-fast.js"]) {
  let ok = false;
  for (const prefix of [`webclient/${version}-RobloxWebClient`, `webclient/${version}`, `${version}-RobloxWebClient`]) {
    const result = await assetFetch(`https://setup.rbxcdn.com/${prefix}/${file}`);
    ok = result.ok;
    await result.body?.cancel();
    if (ok) break;
  }
  if (!ok) throw new Error("Could not cache " + file);
  console.log("Cached " + file);
}
console.log("Core engine files are local. Fonts, shaders and other engine content are cached when requested.");
