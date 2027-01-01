import { checkEndpoint, endpointFor, endpointsFor, parseBatch, runBatch, scramjetEndpoints } from "./probe.js";

const byId = id => document.getElementById(id);
const configuredRelay = document.documentElement.dataset.relay;
const form = document.querySelector("main form");
const input = byId("url");
const list = byId("urls");
const monitor = document.querySelector(".monitor");
const hint = byId("hint");
const defaultHint = hint.cloneNode(true);
const submit = byId("submit");
const attempts = byId("attempts");
const timeout = byId("timeout");
const mode = byId("mode");
const results = byId("results");
const progress = byId("progress");
const copyFastest = byId("copy-fastest");
let bulk = false;
let active;

function settings() {
  return { mode: mode.value, pageURL: location.href, timeout: Number(timeout.value) * 1000 };
}

function targets() {
  return (mode.value === "scramjet" ? scramjetEndpoints : endpointsFor)(input.value, location.href);
}

// Decorative signal ribbon. The measurements below it come from the socket.
const wave = document.querySelector(".wave g");
for (let i = 0; i <= 24; i++) {
  const t = i / 24;
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", `M-10 75
    C${90 - t * 38} 75 ${85 + t * 43} ${163 - t * 145} ${150 + t * 40} 75
    S${210 + t * 46} ${-52 + t * 223} ${265 + t * 35} 75
    S${346 + t * 25} ${151 - t * 145} 410 75`);
  path.setAttribute("opacity", 0.38 + 0.5 * Math.abs(2 * t - 1));
  wave.append(path);
}

function theme(dark) {
  document.documentElement.classList.toggle("dark", dark);
  byId("theme").querySelector("use").setAttribute("href", dark ? "#sun" : "#moon");
  byId("theme").setAttribute("aria-pressed", String(dark));
}
theme(matchMedia("(prefers-color-scheme: dark)").matches);
byId("theme").onclick = () => theme(!document.documentElement.classList.contains("dark"));
byId("help").onclick = () => document.querySelector("dialog").showModal();

function display(state, title, detail = "", socket = "—", protocol = "—", elapsed = "—", scramjet = "—") {
  monitor.dataset.state = state;
  byId("result").textContent = title;
  byId("detail").textContent = detail;
  byId("detail").hidden = !detail;
  byId("socket").textContent = socket;
  byId("protocol").textContent = protocol;
  byId("scramjet").textContent = scramjet;
  byId("elapsed").textContent = elapsed;
}

function endpointLabel(url) {
  const endpoint = new URL(url);
  const code = document.createElement("code");
  code.textContent = endpoint.origin + endpoint.pathname + (endpoint.search ? "?…" : "");
  return code;
}

function showAttempts(results, transport) {
  const list = attempts.querySelector("ol");
  list.replaceChildren();
  for (const result of results) {
    const description = {
      detected: "Wisp greeting received",
      invalid: "Unexpected first message",
      blocked: "Browser blocked the connection",
      closed: "Closed without a greeting",
      failed: "WebSocket upgrade failed",
      unverified: "Could not verify the internal listener",
      timeout: result.opened ? "No greeting before timeout" : "WebSocket did not open in time"
    };
    const item = document.createElement("li");
    const method = result.local ? "Internal WebSocket" : result.protocol || "Standard WebSocket";
    const label = result.local ? document.createElement("code") : endpointLabel(result.url);
    if (result.local) label.textContent = "This server · /wisp/";
    item.append(label, [method, description[result.status], result.elapsed + " ms"].join(" · "));
    list.append(item);
  }
  if (transport) {
    const item = document.createElement("li");
    const label = document.createElement("code");
    label.textContent = "Scramjet · HTTPS via Wisp";
    item.append(label, transport.detail + " · " + transport.elapsed + " ms");
    list.append(item);
  }
  attempts.hidden = false;
  attempts.open = transport ? transport.status !== "passed" :
    !results.some(result => !result.local && result.status === "detected");
}

function preview() {
  const field = bulk ? list : input;
  attempts.hidden = results.hidden = progress.hidden = copyFastest.hidden = true;
  results.tBodies[0].replaceChildren();
  field.removeAttribute("aria-invalid");
  hint.classList.remove("error");
  byId("clear").hidden = !field.value;
  if (bulk) {
    const { entries, duplicates } = parseBatch(list.value, settings());
    const count = entries.length;
    submit.querySelector("span").textContent = count ? `Test ${count} URL${count === 1 ? "" : "s"}` : "Test URLs";
    hint.textContent = "One URL per line. " + (duplicates
      ? `${duplicates} duplicate${duplicates === 1 ? "" : "s"} skipped.`
      : "Blank lines and duplicate checks are skipped.");
    display("idle", "Ready to compare", "The fastest successful test will appear first.");
    return;
  }
  submit.querySelector("span").textContent = "Test URL";
  display("idle", "Ready to test");
  hint.replaceChildren(...defaultHint.cloneNode(true).childNodes);
  if (!input.value.trim()) return;
  try {
    const urls = targets();
    hint.replaceChildren("Endpoint ", endpointLabel(urls[0]));
    if (urls.length > 1) hint.append(" then / if needed");
  } catch {
    // Wait until submission to show errors while someone is typing.
  }
}

function selectView(isBulk) {
  bulk = isBulk;
  input.hidden = input.disabled = bulk;
  list.hidden = list.disabled = !bulk;
  form.classList.toggle("bulk", bulk);
  monitor.classList.toggle("bulk", bulk);
  monitor.querySelector("dl").hidden = bulk;
  byId("single").setAttribute("aria-pressed", String(!bulk));
  byId("bulk").setAttribute("aria-pressed", String(bulk));
  byId("local").querySelector("span").textContent = configuredRelay
    ? (bulk ? "Add Overcloaked" : "Use Overcloaked")
    : (bulk ? "Add this server" : "Use this server");
  byId("clear").setAttribute("aria-label", bulk ? "Clear URLs" : "Clear URL");
  byId("caption").textContent = bulk ? "Bulk results" : "Test result";
  preview();
}

byId("single").onclick = () => selectView(false);
byId("bulk").onclick = () => selectView(true);
input.oninput = list.oninput = mode.onchange = preview;
input.onpaste = event => {
  const text = event.clipboardData?.getData("text/plain").trim();
  if (active || !text || !/[\r\n]/.test(text)) return;
  event.preventDefault();
  list.value = text;
  selectView(true);
  list.focus();
};
list.onkeydown = event => {
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !active) {
    event.preventDefault();
    form.requestSubmit();
  }
};
byId("local").onclick = () => {
  const local = endpointFor(configuredRelay || "/wisp/", location.href);
  if (bulk) {
    if (!parseBatch(list.value, settings()).entries.some(entry => entry.urls?.[0] === local)) {
      list.value = list.value.trimEnd() + (list.value.trim() ? "\n" : "") + local;
    }
  } else {
    input.value = local;
  }
  preview();
  (bulk ? list : input).focus();
};
byId("clear").onclick = () => {
  const field = bulk ? list : input;
  field.value = "";
  preview();
  field.focus();
};

function testing(busy) {
  input.readOnly = list.readOnly = busy;
  timeout.disabled = mode.disabled = busy;
  byId("single").disabled = byId("bulk").disabled = busy;
  byId("local").disabled = byId("clear").disabled = busy;
  submit.querySelector("use").setAttribute("href", busy ? "#stop" : "#play");
  if (busy) submit.querySelector("span").textContent = "Cancel";
}

function transportDetail(transport) {
  return {
    passed: "Verified Scramjet’s service worker from cdn.jsdelivr.net.",
    http: `The relay returned HTTP ${transport.http} for the Scramjet script.`,
    unexpected: "HTTP 200 received, but the response didn’t match Scramjet’s script.",
    timeout: transport.stage === "loading" ? "Loading Scramjet took too long." : "The HTTPS request through Wisp timed out.",
    unavailable: "The Scramjet transport couldn’t load in this browser.",
    failed: "Wisp replied, but Scramjet’s HTTPS request failed."
  }[transport.status];
}

async function testSingle(urls, options) {
  let attempt = 0;
  let progress;
  const { result, transport, elapsed: total, cancelled } = await checkEndpoint(urls, {
    ...options,
    onAttempt(url, protocol) {
      hint.replaceChildren("Checking ", endpointLabel(url));
      progress = `Attempt ${++attempt} · ${protocol || "Standard WebSocket"} · ${timeout.value}s limit`;
      display("busy", "Connecting…", progress, "Opening…");
    },
    onOpen: () => display("busy", "Checking greeting…", progress, "Opened"),
    onLocalGreeting(greeting) {
      display("busy", "Wisp detected on server", "Waiting for this browser’s connection…",
        "Checking…", "Wisp " + greeting.version);
    },
    onLoading: greeting => display("busy", "Loading Scramjet…", "Wisp greeting received.",
      "Opened", "Wisp " + greeting.version, "—", "Loading"),
    onRequest: greeting => display("busy", "Testing Scramjet…", "Fetching the service worker through Wisp.",
      "Opened", "Wisp " + greeting.version, "—", "Checking")
  });
  const { status, greeting, opened, url } = result;
  if (cancelled) {
    preview();
    display("idle", "Test cancelled");
    return;
  }
  hint.replaceChildren(status === "detected" ? "Detected at " : "Endpoint ", endpointLabel(url));
  if (transport) transport.detail = transportDetail(transport);
  showAttempts(result.attempts, transport);
  const time = total < 1000 ? total + " ms" : (total / 1000).toFixed(1) + " s";
  if (transport) {
    const passed = transport.status === "passed";
    const summary = passed ? "HTTP 200" : transport.status === "http" ? "HTTP " + transport.http :
      transport.status === "timeout" ? "Timed out" : "Unverified";
    display(passed ? "success" : "warning", passed ? "Works with Scramjet" : "Scramjet unverified",
      transport.detail, "Opened", "Wisp " + greeting.version, time, summary);
  } else if (result.localGreeting) {
    const browser = opened ? "No greeting" : status === "timeout" ? "Timed out" : "Failed";
    const detail = "The relay answered internally. This browser couldn’t verify the public connection.";
    display("warning", "Wisp detected on server", detail, browser, "Wisp " + result.localGreeting.version, time);
  } else if (status === "detected") {
    const detail = greeting.version === "v1"
      ? `CONTINUE · ${greeting.queue.toLocaleString()}-packet buffer`
      : `INFO · ${greeting.extensions} extension${greeting.extensions === 1 ? "" : "s"} advertised`;
    display("success", "Wisp detected", detail, "Opened", "Wisp " + greeting.version, time);
  } else if (status === "invalid") {
    display("warning", "Wisp not detected", "The first message didn’t match a Wisp greeting.", "Opened", "Unknown", time);
  } else if (opened) {
    const detail = status === "closed" ? "The socket closed before a greeting arrived." : `No greeting arrived within ${timeout.value} seconds.`;
    display("warning", "No Wisp greeting", detail, "Opened", "Unknown", time);
  } else {
    const insecure = location.protocol === "https:" && url.startsWith("ws:");
    const detail = insecure ? "Try wss:// instead. A secure page can block ws:// connections."
      : status === "timeout" ? "The WebSocket didn’t open in time. Wisp support is unknown."
      : "Check the URL and port. The server may restrict which sites can connect.";
    if (status === "timeout") display("warning", "Check inconclusive", detail, "Timed out", "Unknown", time);
    else display("error", "Connection failed", detail, "Failed", "—", time);
  }
}

function batchStatus(entry) {
  const { result, transport } = entry.check ?? {};
  if (entry.state === "passed") return transport ? "HTTP 200" : "Wisp " + result.greeting.version;
  if (entry.state === "failed") {
    if (transport) return transport.status === "timeout" ? "Timed out" : "HTTPS failed";
    if (result?.localGreeting) return "Server only";
    return {
      timeout: "Timed out", invalid: "Not Wisp", closed: "No greeting", blocked: "Blocked"
    }[result?.status] ?? "Failed";
  }
  return {
    invalid: "Invalid URL", queued: "Queued", checking: "Connecting…",
    scramjet: "Testing HTTPS…", cancelled: "Cancelled"
  }[entry.state];
}

function renderEntry(row, entry) {
  row.dataset.state = entry.state;
  const [rank, server, status, time] = row.cells;
  const { result, transport, elapsed } = entry.check ?? {};
  rank.textContent = "—";
  status.textContent = batchStatus(entry);
  time.textContent = elapsed == null || entry.state === "cancelled" ? "—" : elapsed.toLocaleString() + " ms";
  const url = result?.url ?? entry.urls?.[0];
  if (url) server.replaceChildren(endpointLabel(url));
  else server.textContent = "Line " + entry.line;
  const detail = entry.error || (entry.state === "failed" && transport && transportDetail(transport));
  if (detail) {
    const message = document.createElement("small");
    message.textContent = detail;
    server.append(message);
  }
}

async function testBatch(entries, options) {
  const body = results.tBodies[0];
  const rows = new Map();
  body.replaceChildren();
  let failed = 0;
  let invalid = 0;
  for (const entry of entries) {
    if (entry.error) invalid++;
    const row = body.insertRow();
    for (let i = 0; i < 4; i++) row.insertCell();
    rows.set(entry, row);
    renderEntry(row, entry);
  }
  results.hidden = progress.hidden = false;
  progress.max = entries.length;
  progress.value = invalid;
  function summary(passed) {
    return [passed + " passed", failed + " failed", invalid && invalid + " invalid"].filter(Boolean).join(" · ");
  }
  function report(passed) {
    progress.value = passed + failed + invalid;
    display("busy", `${progress.value} of ${entries.length} checked`, summary(passed));
  }
  report(0);
  const ranked = await runBatch(entries, {
    ...options,
    onUpdate(entry, ranked) {
      const row = rows.get(entry);
      renderEntry(row, entry);
      if (entry.state === "passed") {
        // Only the new success needs to move. Existing rows keep their order.
        const position = ranked.indexOf(entry);
        body.insertBefore(row, body.rows[position]);
        for (let i = position; i < ranked.length; i++) {
          body.rows[i].cells[0].textContent = i + 1;
        }
      } else if (entry.state === "failed") {
        failed++;
      } else return;
      report(ranked.length);
    }
  });
  progress.hidden = true;
  const cancelled = options.signal.aborted;
  const detail = summary(ranked.length);
  if (cancelled) {
    display("idle", "Bulk test cancelled", detail + " · " + (entries.length - progress.value) + " cancelled");
  } else {
    display(ranked.length ? "success" : "warning", "Bulk test complete", detail);
  }
  if (ranked.length) {
    const url = ranked[0].check.result.url;
    const label = copyFastest.querySelector("span");
    label.textContent = "Copy fastest";
    copyFastest.hidden = false;
    copyFastest.onclick = async () => {
      try {
        await navigator.clipboard.writeText(url);
        label.textContent = "Copied!";
      } catch {
        label.textContent = "Copy blocked";
      }
    };
  }
}

form.onsubmit = async event => {
  event.preventDefault();
  if (active) {
    active.abort();
    return;
  }
  const options = settings();
  const field = bulk ? list : input;
  let targetsToTest;
  try {
    targetsToTest = bulk ? parseBatch(list.value, options).entries : targets();
    if (!targetsToTest.length) throw new Error("Enter at least one server URL.");
  } catch (error) {
    field.setAttribute("aria-invalid", "true");
    hint.classList.add("error");
    hint.textContent = error.message;
    field.focus();
    return;
  }

  active = new AbortController();
  options.signal = active.signal;
  const action = submit.querySelector("span");
  const previous = action.textContent;
  testing(true);
  attempts.hidden = copyFastest.hidden = true;
  try {
    if (bulk) await testBatch(targetsToTest, options);
    else await testSingle(targetsToTest, options);
  } finally {
    active = null;
    testing(false);
    action.textContent = previous;
  }
};

window.addEventListener("pagehide", () => active?.abort());
selectView(location.search === "?mode=bulk");
testing(false);
submit.disabled = false;

// A shareable diagnostic link only checks the site's configured relay.
if (location.search === "?check=self") {
  byId("local").click();
  form.requestSubmit();
}
