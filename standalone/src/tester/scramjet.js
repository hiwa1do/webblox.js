import { createScramjetTransport, requestScramjetScript } from "./probe.js";

// Each test gets a fresh libcurl session. Terminating this browser worker
// discards its connection pool, WebAssembly instance and sockets.
self.onmessage = async ({ data: url }) => {
  let stage = "loading";
  try {
    const transport = await createScramjetTransport(url);
    stage = "request";
    self.postMessage({ stage });
    self.postMessage(await requestScramjetScript(transport));
  } catch {
    self.postMessage({ status: stage === "loading" ? "unavailable" : "failed" });
  }
};
