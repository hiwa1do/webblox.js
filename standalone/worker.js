import { readFile } from "node:fs/promises";
import { captureLoginToken } from "./src/session.js";
import { assetFetch as fetch } from "./src/assets.js";

const DEFAULT_WISP_URL = process.env.WISP_URL || "/wisp/";
if (DEFAULT_WISP_URL !== "/wisp/") {
  const url = new URL(DEFAULT_WISP_URL);
  if (!["ws:", "wss:"].includes(url.protocol) || url.username || url.password || url.hash) {
    throw new Error("WISP_URL must be a ws:// or wss:// relay URL");
  }
}
function wispURL(request) {
  const url = new URL(DEFAULT_WISP_URL, request.url);
  if (url.protocol === "http:") url.protocol = "ws:";
  if (url.protocol === "https:") url.protocol = "wss:";
  return url.href;
}
const TESTER_FILES = new Set(["index.html", "style.css", "app.js", "probe.js", "scramjet.js"]);

const SCRAMJET_REPO = "asset:scramjet";
const WEBBLOX_REPO = "asset:webblox";
const EPOXY_URL = "asset:epoxy/index.mjs";
const ROBLOX_VERSION_URL = "https://clientsettings.roblox.com/v2/client-version/WebClientApp";
const SCRAMJET_COOKIE_DB = "__hmxiqeqbgz8_thmxiqe";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".otf": "font/otf",
  ".ttf": "font/ttf",
  ".woff": "font/woff",
  ".woff2": "font/woff2"
};

let cachedEngineVersion = null;
let engineVersionExpiry = 0;
const engineConfigs = new Map();

function getMime(path) {
  const name = path.split("/").pop() || "";
  const dot = name.lastIndexOf(".");

  if (dot < 0) return "application/octet-stream";

  return MIME_TYPES[name.slice(dot).toLowerCase()] ||
    "application/octet-stream";
}

function makeHeaders(extra = {}, isolated = false) {
  const headers = new Headers(extra);

  headers.set("X-Content-Type-Options", "nosniff");
  if (!headers.has("Referrer-Policy")) headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("Cross-Origin-Resource-Policy", "cross-origin");

  if (isolated) {
    headers.set("Cross-Origin-Opener-Policy", "same-origin");
    headers.set("Cross-Origin-Embedder-Policy", "require-corp");
  }

  return headers;
}

function makeResponse(
  body,
  status = 200,
  extra = {},
  request = null,
  isolated = false
) {
  const noBody =
    request?.method === "HEAD" ||
    status === 204 ||
    status === 205 ||
    status === 304;

  return new Response(noBody ? null : body, {
    status,
    headers: makeHeaders(extra, isolated)
  });
}

async function proxy(target, request, overrides = {}, isolated = false) {
  const requestHeaders = new Headers();

  for (const name of [
    "Accept",
    "Range",
    "If-None-Match",
    "If-Modified-Since"
  ]) {
    const value = request.headers.get(name);

    if (value) requestHeaders.set(name, value);
  }

  const upstream = await fetch(target, {
    method: request.method === "HEAD" ? "HEAD" : "GET",
    headers: requestHeaders,
    redirect: "follow"
  });

  const outputHeaders = {};

  for (const name of [
    "Content-Type",
    "Content-Range",
    "Accept-Ranges",
    "ETag",
    "Last-Modified",
    "Cache-Control",
    "Expires"
  ]) {
    const value = upstream.headers.get(name);

    if (value) outputHeaders[name] = value;
  }

  Object.assign(outputHeaders, overrides);

  const noBody =
    request.method === "HEAD" ||
    upstream.status === 204 ||
    upstream.status === 205 ||
    upstream.status === 304;

  return new Response(noBody ? null : upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: makeHeaders(outputHeaders, isolated)
  });
}

const PLAY_PLUGIN = String.raw`
function createBloxLaunchPlugin(ManagedPlugin) {
  const ID = /^[1-9]\d{0,18}$/;
  const SERVER_ID = /^[A-Za-z0-9-]{1,64}$/;
  const GAME_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  const ROBLOX_HOST = /^(?:(?:play|www)\.)?roblox\.com$|^play\.sitetest[1-3]\.robloxlabs\.com$/i;
  const LAUNCHER_HOST = /(^|\.)(roblox\.com|robloxlabs\.com)$/i;
  const PROTOCOL = /^(roblox-player|roblox-client|roblox)(?:-sitetest([1-3]))?:/i;

  const MESSAGES = {
    "popup-blocked": "Allow pop-ups for this site, then press Play again.",
    "not-playing": "Your friend isn't in a game you can join.",
    "unreachable": "Couldn't reach Roblox to find your friend.",
    "unsupported": "This Roblox launch type is not supported."
  };

  function param(params, name) {
    const wanted = name.toLowerCase();

    for (const [key, value] of params) {
      if (key.toLowerCase() === wanted) return value;
    }

    return undefined;
  }

  function makeLaunch(placeId, serverId) {
    if (placeId === undefined || !ID.test(String(placeId))) {
      return null;
    }

    const result = {
      placeId: String(placeId)
    };

    if (serverId && SERVER_ID.test(String(serverId))) {
      result.serverId = String(serverId);
    }

    return result;
  }

  function parseGamesStart(raw) {
    let url;

    try {
      url = new URL(raw);
    } catch {
      return null;
    }

    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (!ROBLOX_HOST.test(url.hostname)) return null;
    if (url.port || url.username || url.password) return null;

    if (url.pathname.replace(/\/+$/, "").toLowerCase() !== "/games/start") {
      return null;
    }

    return makeLaunch(
      param(url.searchParams, "placeId"),
      param(url.searchParams, "gameInstanceId")
    );
  }

  function parseLauncherProtocol(raw) {
    const match = PROTOCOL.exec(raw);

    if (!match) return null;

    const domain = match[2]
      ? "sitetest" + match[2] + ".robloxlabs.com"
      : "roblox.com";

    const fields = new Map();

    for (const part of raw.slice(match[0].length).split("+")) {
      const colon = part.indexOf(":");

      if (colon > 0) {
        fields.set(
          part.slice(0, colon).toLowerCase(),
          part.slice(colon + 1)
        );
      }
    }

    if ((fields.get("launchmode") || "play").toLowerCase() !== "play") {
      return null;
    }

    const target = fields.get("placelauncherurl");

    if (!target) return null;

    let launcher;

    try {
      launcher = new URL(decodeURIComponent(target));
    } catch {
      return null;
    }

    if (
      (launcher.protocol !== "https:" && launcher.protocol !== "http:") ||
      !LAUNCHER_HOST.test(launcher.hostname) ||
      !/\/game\/placelauncher\.ashx$/i.test(launcher.pathname)
    ) {
      return null;
    }

    return {
      domain,
      launcher
    };
  }

  function parseLaunchUri(raw) {
    if (/^roblox:\/\//i.test(raw)) {
      const match =
        /^roblox:\/\/(?:experiences\/start\??|navigation\/game_details\??|)(.*)$/i.exec(raw);

      if (!match) return null;

      const params = new URLSearchParams(match[1]);

      return makeLaunch(
        param(params, "placeId"),
        param(params, "gameInstanceId") || param(params, "gameId")
      );
    }

    const protocol = parseLauncherProtocol(raw);

    if (!protocol) return null;

    const params = protocol.launcher.searchParams;
    const request = param(params, "request");
    const placeId = param(params, "placeId");

    if (request === "RequestGame") {
      return makeLaunch(placeId);
    }

    if (request === "RequestGameJob") {
      const serverId =
        param(params, "gameId") ||
        param(params, "jobId");

      return serverId ? makeLaunch(placeId, serverId) : null;
    }

    return null;
  }

  function parseFollowUri(raw) {
    const protocol = parseLauncherProtocol(raw);

    if (!protocol) return null;

    const params = protocol.launcher.searchParams;

    if (param(params, "request") !== "RequestFollowUser") {
      return null;
    }

    const userId = param(params, "userId");

    if (!userId || !ID.test(userId)) return null;

    return {
      userId,
      domain: protocol.domain
    };
  }

  function bloxUrl(launch) {
    const url = new URL("/blox/", location.href);

    url.searchParams.set("placeId", launch.placeId);

    if (launch.serverId) {
      url.searchParams.set("gameInstanceId", launch.serverId);
    }

    const wisp = new URL(${JSON.stringify(DEFAULT_WISP_URL)}, location.href);
    if (wisp.protocol === "http:") wisp.protocol = "ws:";
    if (wisp.protocol === "https:") wisp.protocol = "wss:";

    url.searchParams.set("wisp", wisp.href);

    return url.href;
  }

  function getCurrentPlaceId(win, client) {
    const candidates = [win.location.href];

    try {
      const original = client.unrewriteUrl(win.location.href);

      if (original && original !== win.location.href) {
        candidates.unshift(original);
      }
    } catch {}

    for (const candidate of candidates) {
      try {
        const parsed = new URL(candidate);
        const match = parsed.pathname.match(/^\/games\/([1-9]\d{0,18})(?:\/|$)/i);

        if (match) return match[1];
      } catch {}
    }

    const meta = win.document.querySelector("[data-place-id], [data-placeid]");

    const value =
      meta?.getAttribute("data-place-id") ||
      meta?.getAttribute("data-placeid");

    return value && ID.test(value) ? value : null;
  }

  function installGameBanner(client, win) {
    const doc = win.document;
    const bannerId = "webblox-play-game-banner";
    let lastUrl = win.location.href;

    function updateBanner() {
      const placeId = getCurrentPlaceId(win, client);
      const existing = doc.getElementById(bannerId);

      if (!placeId) {
        existing?.remove();
        return;
      }

      if (existing?.dataset.placeId === placeId) return;

      existing?.remove();

      if (!doc.body) return;

      const banner = doc.createElement("div");
      banner.id = bannerId;
      banner.dataset.placeId = placeId;

      Object.assign(banner.style, {
        position: "sticky",
        top: "0",
        zIndex: "2147483647",
        width: "100%",
        minHeight: "58px",
        boxSizing: "border-box",
        background: "#191b20",
        color: "#fff",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        gap: "16px",
        padding: "10px 20px",
        fontFamily: "Arial, sans-serif",
        borderBottom: "1px solid #34363d"
      });

      const label = doc.createElement("span");
      label.textContent = "Want to play this game?";

      Object.assign(label.style, {
        fontSize: "14px",
        fontWeight: "600"
      });

      const button = doc.createElement("button");
      button.type = "button";
      button.textContent = "Play this game";

      Object.assign(button.style, {
        background: "#fff",
        color: "#191b20",
        border: "0",
        borderRadius: "7px",
        padding: "10px 20px",
        fontSize: "14px",
        fontWeight: "700",
        cursor: "pointer"
      });

      button.addEventListener("click", () => openBlox({ placeId }));

      banner.append(label, button);
      doc.body.prepend(banner);
    }

    updateBanner();

    const observer = new win.MutationObserver(updateBanner);

    observer.observe(doc.documentElement, {
      childList: true,
      subtree: true
    });

    win.addEventListener("popstate", updateBanner);
    win.addEventListener("hashchange", updateBanner);

    win.setInterval(() => {
      if (win.location.href !== lastUrl) {
        lastUrl = win.location.href;
        updateBanner();
      }
    }, 500);
  }

  function popupFeatures() {
    const width = Math.round(screen.availWidth * 0.9);
    const height = Math.round(screen.availHeight * 0.9);
    const left = Math.round((screen.availWidth - width) / 2);
    const top = Math.round((screen.availHeight - height) / 2);

    return "popup=yes,width=" + width +
      ",height=" + height +
      ",left=" + left +
      ",top=" + top;
  }

  function open(url) {
    return window.open(url, "_blank", popupFeatures());
  }

  function notify(message) {
    window.alert(message);
  }

  function openBlox(launch) {
    if (!open(bloxUrl(launch))) {
      notify(MESSAGES["popup-blocked"]);
    }
  }

  async function lookupFollow(fetcher, follow) {
    const endpoint =
      "https://presence." + follow.domain + "/v1/presence/users";

    const body = JSON.stringify({
      userIds: [Number(follow.userId)]
    });

    const headers = {
      "content-type": "application/json"
    };

    let response;

    try {
      response = await fetcher(endpoint, {
        method: "POST",
        credentials: "include",
        headers,
        body
      });

      const csrf = response.status === 403
        ? response.headers.get("x-csrf-token")
        : null;

      if (csrf) {
        headers["x-csrf-token"] = csrf;

        response = await fetcher(endpoint, {
          method: "POST",
          credentials: "include",
          headers,
          body
        });
      }
    } catch {
      throw new Error("unreachable");
    }

    if (!response.ok) {
      throw new Error("unreachable");
    }

    const data = await response.json();

    const presence = Array.isArray(data.userPresences)
      ? data.userPresences[0]
      : null;

    if (!presence || presence.userPresenceType !== 2) {
      throw new Error("not-playing");
    }

    const placeId = String(presence.placeId || "");

    if (!ID.test(placeId)) {
      throw new Error("not-playing");
    }

    const gameId =
      typeof presence.gameId === "string" &&
      GAME_ID.test(presence.gameId)
        ? presence.gameId
        : null;

    return makeLaunch(placeId, gameId);
  }

  async function openFollow(fetcher, follow) {
    const popup = open("about:blank");

    if (!popup) {
      notify(MESSAGES["popup-blocked"]);
      return;
    }

    try {
      const launch = await lookupFollow(fetcher, follow);
      popup.location.replace(bloxUrl(launch));
    } catch (error) {
      popup.close();
      notify(MESSAGES[error.message] || MESSAGES.unreachable);
    }
  }

  function handleProtocol(win, raw) {
    if (typeof raw !== "string" || !PROTOCOL.test(raw)) {
      return false;
    }

    const launch = parseLaunchUri(raw);

    if (launch) {
      openBlox(launch);
      return true;
    }

    const follow = parseFollowUri(raw);

    if (follow) {
      void openFollow(win.fetch.bind(win), follow);
      return true;
    }

    notify(MESSAGES.unsupported);
    return true;
  }

  function resolveGamesStart(client, raw) {
    let absolute;

    try {
      absolute = new URL(raw, client.meta.base.href).href;
    } catch {
      return null;
    }

    const direct = parseGamesStart(absolute);

    if (direct) return direct;

    try {
      const original = client.unrewriteUrl(absolute);

      return original === absolute
        ? null
        : parseGamesStart(original);
    } catch {
      return null;
    }
  }

  function hookWindow({ client, window: win }) {
    const SELF_TARGETS = [
      "_self",
      "_parent",
      "_top",
      "_unfencedtop"
    ];

    client.Proxy("window.open", {
      apply(context) {
        const target = context.args[1] == null
          ? "_blank"
          : String(context.args[1]).toLowerCase();

        if (SELF_TARGETS.includes(target) && context.args[0] == null) {
          return;
        }

        const raw = context.args[0] == null
          ? ""
          : String(context.args[0]);

        if (handleProtocol(win, raw)) {
          context.return(null);
          return;
        }

        const launch = raw
          ? resolveGamesStart(client, raw)
          : null;

        if (!launch) return;

        context.return(null);
        openBlox(launch);
      }
    });

    const onClick = function(event) {
      if (
        event.defaultPrevented ||
        (event.button !== 0 && event.button !== 1)
      ) return;

      const anchor = event.composedPath().find(function(node) {
        return node instanceof win.Element &&
          node.matches("a[href], area[href]");
      });

      if (!anchor) return;

      const href = anchor.getAttribute("href") || "";

      if (handleProtocol(win, href)) {
        event.preventDefault();
        return;
      }

      const launch =
        resolveGamesStart(client, href) ||
        resolveGamesStart(client, anchor.href);

      if (!launch) return;

      event.preventDefault();
      openBlox(launch);
    };

    win.addEventListener("click", onClick);
    win.addEventListener("auxclick", onClick);

    client.RawTrap(win.HTMLIFrameElement.prototype, "src", {
      set(context, value) {
        if (!handleProtocol(win, value)) {
          context.set(value);
        }
      }
    });

    client.Proxy("Element.prototype.setAttribute", {
      apply(context) {
        const name = context.args[0];
        const value = context.args[1];

        if (
          typeof name !== "string" ||
          name.toLowerCase() !== "src" ||
          typeof value !== "string" ||
          !PROTOCOL.test(value) ||
          !(context.this instanceof win.HTMLIFrameElement)
        ) return;

        if (handleProtocol(win, value)) {
          context.return(undefined);
        }
      }
    });

    installGameBanner(client, win);
  }

  function interceptNavigation(context, result) {
    const parsed = context.parsed;

    if (parsed.isIframe) return;

    if (
      parsed.destination !== "document" &&
      parsed.destination !== "iframe"
    ) return;

    const launch = parseGamesStart(parsed.url.href);

    if (!launch) return;

    const Headers = context.request.initialHeaders.constructor;

    result.response = {
      body: "<!doctype html><meta charset='utf-8'><title>Launching Roblox</title><body style='margin:0;display:grid;place-items:center;height:100vh;font:15px system-ui;background:Canvas;color:CanvasText'>Opening Webblox…",
      headers: Headers.fromRawHeaders([
        ["content-type", "text/html; charset=utf-8"],
        ["cache-control", "no-store"]
      ]),
      status: 200,
      statusText: "OK"
    };

    openBlox(launch);
  }

  class BloxLaunchPlugin extends ManagedPlugin {
    constructor() {
      super("webblox-launch", []);
    }

    install(host) {
      super.install(host);

      this.tap(host.hooks.init.post, hookWindow);
      this.tap(host.hooks.fetch.intercept, interceptNavigation);
    }
  }

  return new BloxLaunchPlugin();
}
`;

export function retryPartialTransfers(transport) {
  const request = transport.request.bind(transport);
  transport.request = async (...args) => {
    const method = String(args[1] || "GET").toUpperCase();
    for (let attempt = 0; ; attempt++) {
      try {
        return await request(...args);
      } catch (error) {
        if (attempt >= 2 || !["GET", "HEAD"].includes(method) ||
            !/error code 18\b|Transferred a partial file/i.test(String(error))) throw error;
        await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)));
      }
    }
  };
}

function patchScramjetHTML(html, relay) {
  const hosts = /var PROXY_HOSTS\s*=\s*\[[^\]]*\];/;
  // These pinned upstream settings must be replaced: browser assets stay local.
  const repoSetting = /var PROXY_REPO\s*=\s*['"][^'"]+['"];/;
  if (!repoSetting.test(html) || !hosts.test(html)) throw new Error("Could not locate local proxy asset settings.");
  html = html.replace(repoSetting, "var PROXY_REPO = '/assets/prox';")
    .replace(hosts, "var PROXY_HOSTS = [location.origin];");
  // Discard the upstream relay list and ignore saved endpoints from older builds.
  const endpoints = /var W1SP_ENDPOINTS\s*=\s*\[[^\]]*\];/;
  const saved = "localStorage.getItem('pzW1sp')";
  if (!endpoints.test(html) || !html.includes(saved)) {
    throw new Error("Could not locate Scramjet's Wisp settings.");
  }
  html = html.replace(endpoints, `var W1SP_ENDPOINTS = [
    ${JSON.stringify(relay)}
  ];`).replaceAll(saved, "''");
  html = html.replace("await transport.init();", `await transport.init();
      (${retryPartialTransfers.toString()})(transport);`);

  // A cold forwarded port can take longer than the upstream 2.5 second probe.
  html = html.replace("probeW1sp(url).then", "probeW1sp(url, 10000).then")
    .replace("No relay accepted a connection. Reload the page to retry.",
      "Could not connect to the configured Wisp relay. Check that the relay is available and this site allows WebSocket connections.");

  const styleEnd = html.indexOf("</style>");

  if (styleEnd < 0) {
    throw new Error("Scramjet browser stylesheet was not found.");
  }

  const hideBrowserUI = `
#tabstrip,
#toolbar,
#bookmarks-bar,
#pz-new-tab,
#pz-home {
  display: none !important;
}


#pz-main {
  flex: 1 1 auto !important;
  width: 100%;
  height: 100%;
  min-height: 0;
}
body.bare #pz-main {
  height: 100vh;
}
`;

  html =
    html.slice(0, styleEnd) +
    hideBrowserUI +
    html.slice(styleEnd);

  const tabMarker = "function createTab(url) {";

  if (!html.includes(tabMarker)) {
    throw new Error("Could not locate Scramjet's tab creation function.");
  }

  html = html.replace(
    tabMarker,
    PLAY_PLUGIN + "\n" + tabMarker
  );

  const frameMarker = "frame: controller.createFrame(iframe),";

  if (!html.includes(frameMarker)) {
    throw new Error("Could not locate Scramjet's frame creation call.");
  }

  html = html.replace(
    frameMarker,
    `frame: controller.createFrame(iframe, {
      plugins: [
        createBloxLaunchPlugin(window._pnclg8f.ManagedPlugin)
      ]
    }),`
  );

  const defaultPage = "var first = pendingUrl || PROXY_HOME;";

  if (!html.includes(defaultPage)) {
    throw new Error("Could not locate Scramjet's initial page.");
  }

  html = html.replace(
    defaultPage,
    "var first = pendingUrl || 'https://www.roblox.com/';"
  );

  const bootMarker = "function boot() {\n  handleHashTarget();";

  if (!html.includes(bootMarker)) {
    throw new Error("Could not locate Scramjet's boot function.");
  }

  html = html.replace(
    bootMarker,
    `function boot() {
  import('/session.js').then(function(module) {
    module.installSessionUI({
      initialToken: window.__webbloxTakeLoginToken ? window.__webbloxTakeLoginToken() : undefined,
      getController: function() { return controller && tabs.length ? controller : null; },
      getTransport: function() { return proxyTransport; },
      navigate: function(url) { navigate(url); }
    });
    delete window.__webbloxTakeLoginToken;
  }).catch(function() { toast('Cookie sign-in could not load. Reload to try again.'); });
  enterBareMode();
  handleHashTarget();`
  );

  return html;
}

async function serveScramjetHome(request, login = false) {
  const upstream = await fetch(SCRAMJET_REPO + "/index.html", {
    headers: {
      Accept: "text/html"
    }
  });

  if (!upstream.ok) {
    return makeResponse(
      "Could not load Scramjet Browser: HTTP " + upstream.status,
      502,
      {
        "Content-Type": "text/plain; charset=utf-8"
      },
      request
    );
  }

  let html = await upstream.text();

  try {
    html = patchScramjetHTML(html, wispURL(request));
    if (login) {
      if (!/<head(?:\s[^>]*)?>/i.test(html)) throw new Error("Login page head was not found.");
      html = html.replace(/<head(?:\s[^>]*)?>/i, match => match +
        `<script>window.__webbloxTakeLoginToken = (${captureLoginToken.toString()})(location, history);</script>`);
    }
  } catch (error) {
    return makeResponse(
      "Scramjet patch error:\n" + error.message,
      502,
      {
        "Content-Type": "text/plain; charset=utf-8"
      },
      request
    );
  }

  return makeResponse(
    html,
    200,
    {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": login ? "no-referrer" : "strict-origin-when-cross-origin",
      "X-Robots-Tag": "noindex, nofollow"
    },
    request
  );
}

async function serveScramjetFile(path, request) {
  return proxy(
    SCRAMJET_REPO + "/" + path,
    request,
    {
      "Content-Type": getMime(path),
      "Cache-Control": "public, max-age=3600"
    }
  );
}

function patchWebbloxHost(source) {
  source = source.replace(
    '<p>If this site has a proxy browser, sign in to roblox.com there (choose the email one-time code), then press Sign in here.</p>',
    '<p><a href="/login" target="_blank" rel="noopener">Sign in on Roblox</a> in a new tab, then return here and press Sign in. You can also paste a cookie below.</p>'
  );
  source = source.replaceAll(
    "__scramjet_controller",
    SCRAMJET_COOKIE_DB
  );

  const cookieStart = "function sessionFromDump(dump) {";
  const cookieEnd = "\n}\n\n// Puts a candidate session";
  const cs = source.indexOf(cookieStart);
  const ce = source.indexOf(cookieEnd, cs);

  if (cs < 0 || ce < 0) {
    throw new Error("Could not locate Webblox sessionFromDump().");
  }

  const sessionFromDump = `function sessionFromDump(dump) {
  if (typeof dump !== "string") return null;

  let cookies;

  try {
    cookies = JSON.parse(dump);
  } catch {
    return null;
  }

  const now = Date.now();

  const candidates = Object.values(cookies ?? {}).filter(cookie => {
    if (
      cookie?.name !== SESSION ||
      typeof cookie.value !== "string" ||
      !cookie.value
    ) return false;

    const domain = String(cookie.domain || "")
      .replace(/^\\./, "")
      .toLowerCase();

    if (
      domain !== "roblox.com" &&
      !domain.endsWith(".roblox.com")
    ) return false;

    if (cookie.expires) {
      const expiry = typeof cookie.expires === "number"
        ? cookie.expires
        : Date.parse(cookie.expires);

      if (Number.isFinite(expiry) && expiry <= now) return false;
    }

    return true;
  });

  candidates.sort((a, b) => {
    const rank = cookie => {
      const domain = String(cookie.domain || "")
        .replace(/^\\./, "")
        .toLowerCase();

      return domain === "roblox.com" ? 0 : domain.split(".").length;
    };

    return rank(a) - rank(b);
  });

  return candidates[0]?.value ?? null;
}`;

  source =
    source.slice(0, cs) +
    sessionFromDump +
    source.slice(ce + 2);

  const ensureStart = "async function ensureSession() {";
  const ensureEnd = "\n}\n\n// ---- Launcher";
  const es = source.indexOf(ensureStart);
  const ee = source.indexOf(ensureEnd, es);

  if (es < 0 || ee < 0) {
    throw new Error("Could not locate Webblox ensureSession().");
  }

  const ensureSession = `async function ensureSession() {
  const saved = savedSession();
  const manual = localStorage.getItem(MANUAL_KEY) === "1";

  const proxied = await proxySession();

  if (manual && saved) {
    try {
      if (await trySession(saved, true)) return;
    } catch (error) {
      console.warn("[blox] Saved manual session validation failed:", error);
    }
  }

  for (let attempt = 0; attempt < 10; attempt++) {
    const latest = attempt === 0 ? proxied : await proxySession();

    if (latest) {
      try {
        if (await trySession(latest, false)) return;
      } catch (error) {
        console.warn("[blox] Roblox session validation failed:", error);
      }
    }

    await new Promise(resolve => setTimeout(resolve, 250));
  }

  if (saved && !manual) {
    try {
      if (await trySession(saved, false)) return;
    } catch (error) {
      console.warn("[blox] Previous session validation failed:", error);
    }
  }

  return askForSession(saved !== null);
}`;

  source =
    source.slice(0, es) +
    ensureSession +
    source.slice(ee + 2);

  const launcherMarker = "// ---- Launcher";
  const launcherIndex = source.indexOf(launcherMarker);

  if (launcherIndex < 0) {
    throw new Error("Could not locate Webblox launcher section.");
  }

  const watcher = `function startSessionWatcher() {
  let current = savedSession();
  let checking = false;

  setInterval(async () => {
    if (checking) return;

    checking = true;

    try {
      const latest = await proxySession();

      if (!latest || latest === current) return;

      const previous = savedSession();
      const previousManual = localStorage.getItem(MANUAL_KEY) === "1";

      storeSession(latest, false);

      let accepted = false;

      try {
        accepted = await sessionAccepted();
      } catch (error) {
        console.warn("[blox] Could not validate switched account:", error);
      }

      if (accepted) {
        current = latest;
        console.log("[blox] Roblox account session refreshed.");
      } else if (previous) {
        storeSession(previous, previousManual);
      } else {
        forgetSession();
      }
    } catch (error) {
      console.warn("[blox] Account watcher error:", error);
    } finally {
      checking = false;
    }
  }, 1500);
}

`;

  source =
    source.slice(0, launcherIndex) +
    watcher +
    source.slice(launcherIndex);

  const bootCall = "await ensureSession();";

  if (!source.includes(bootCall)) {
    throw new Error("Could not locate Webblox boot session call.");
  }

  source = source.replace(
    bootCall,
    `await ensureSession();
  startSessionWatcher();
  const { installGameControls } = await import("./controls.js");
  installGameControls(document.getElementById("canvas"));`
  );

  return source;
}

async function serveWebbloxHost(request) {
  const upstream = await fetch(WEBBLOX_REPO + "/host.js");

  if (!upstream.ok) {
    return makeResponse(
      "Could not load Webblox host.js.",
      502,
      {
        "Content-Type": "text/plain; charset=utf-8"
      },
      request,
      true
    );
  }

  let source = await upstream.text();

  try {
    source = patchWebbloxHost(source);
  } catch (error) {
    return makeResponse(
      "Webblox account patch error:\n" + error.message,
      502,
      {
        "Content-Type": "text/plain; charset=utf-8"
      },
      request,
      true
    );
  }

  return makeResponse(
    source,
    200,
    {
      "Content-Type": "application/javascript; charset=utf-8",
      "Cache-Control": "no-cache"
    },
    request,
    true
  );
}

async function getEngineVersion() {
  if (
    cachedEngineVersion &&
    Date.now() < engineVersionExpiry
  ) {
    return cachedEngineVersion;
  }

  const res = await fetch(ROBLOX_VERSION_URL, {
    headers: {
      Accept: "application/json"
    }
  });

  if (!res.ok) {
    throw new Error("Roblox version lookup failed: HTTP " + res.status);
  }

  const data = await res.json();

  cachedEngineVersion =
    data.clientVersionUpload ||
    data.version;

  if (!cachedEngineVersion) {
    throw new Error("Roblox did not return an engine version.");
  }

  engineVersionExpiry = Date.now() + 3600000;

  return cachedEngineVersion;
}

function engineCandidates(version, filename) {
  const safe = filename
    .split("/")
    .map(encodeURIComponent)
    .join("/");

  return [
    "https://setup.rbxcdn.com/webclient/" +
      version + "-RobloxWebClient/" + safe,

    "https://setup.rbxcdn.com/webclient/" +
      version + "/" + safe,

    "https://setup.rbxcdn.com/" +
      version + "-RobloxWebClient/" + safe
  ];
}

async function serveEngineFile(filename, request) {
  if (
    !filename ||
    filename.includes("..") ||
    filename.startsWith("/")
  ) {
    return makeResponse(
      "Invalid engine path.",
      400,
      {
        "Content-Type": "text/plain; charset=utf-8"
      },
      request,
      true
    );
  }

  let version;

  try {
    version = await getEngineVersion();
  } catch (error) {
    return makeResponse(
      error.message,
      502,
      {
        "Content-Type": "text/plain; charset=utf-8"
      },
      request,
      true
    );
  }

  // Patch configuration is required before Roblox can start. Read it fully
  // before sending headers, retry transient CDN failures, and cache only valid
  // JSON for this exact engine build. A failed request must never be cached.
  if (filename.startsWith("content/configs/") && filename.endsWith(".json")) {
    const key = version + "/" + filename;
    let text = engineConfigs.get(key);
    if (!text) {
      for (let attempt = 0; attempt < 3 && !text; attempt++) {
        if (attempt) await new Promise(resolve => setTimeout(resolve, 250 * attempt));
        for (const candidate of engineCandidates(version, filename)) {
          try {
            const response = await fetch(candidate, {
              headers: { Accept: "application/json", "Cache-Control": "no-cache" },
              signal: AbortSignal.timeout(15000)
            });
            if (!response.ok) {
              await response.body?.cancel();
              continue;
            }
            const body = await response.text();
            const config = JSON.parse(body);
            if (!config || typeof config !== "object" || Array.isArray(config)) continue;
            if (filename.endsWith("/InExperiencePatchConfig.json") &&
                (!config.LocalAssetURI || !config.LocalAssetHash)) continue;
            text = body;
            engineConfigs.set(key, text);
            break;
          } catch {
            // A truncated body or invalid JSON is retried before responding.
          }
        }
      }
    }
    return makeResponse(text || "Could not download engine configuration: " + filename,
      text ? 200 : 502, {
        "Content-Type": text ? "application/json; charset=utf-8" : "text/plain; charset=utf-8",
        "Cache-Control": "no-store"
      }, request, true);
  }

  // Complete smaller engine assets before replying. Otherwise a dropped CDN
  // connection leaves the client with a successful status and a partial shader
  // or font. Large WebAssembly binaries retain streaming behavior.
  const buffered = !filename.endsWith(".wasm") && !filename.endsWith(".wasm.br");
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise(resolve => setTimeout(resolve, 250 * attempt));
    for (const candidate of engineCandidates(version, filename)) {
      try {
        const result = await proxy(candidate, request, {
          "Content-Type": getMime(filename),
          "Cache-Control": "no-cache"
        }, true);
        if (result.ok || result.status === 206) {
          if (!buffered || request.method === "HEAD") return result;
          const body = await result.arrayBuffer();
          const headers = new Headers(result.headers);
          headers.set("Content-Length", String(body.byteLength));
          return new Response(body, { status: result.status, headers });
        }
        await result.body?.cancel();
      } catch {
        // Retry unsuccessful statuses and failures while consuming the body.
      }
    }
  }

  return makeResponse(
    "Roblox engine file not found: " + filename +
      "\nEngine version: " + version,
    404,
    {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store"
    },
    request,
    true
  );
}

async function engineInfo(request) {
  try {
    const version = await getEngineVersion();
    const candidates = engineCandidates(version, "WebClient.js");
    const results = [];

    for (const url of candidates) {
      try {
        const res = await fetch(url, {
          method: "HEAD"
        });

        results.push({
          url,
          status: res.status,
          available: res.ok
        });
      } catch (error) {
        results.push({
          url,
          available: false,
          error: error.message
        });
      }
    }

    return makeResponse(
      JSON.stringify({
        success: true,
        version,
        candidates: results
      }, null, 2),
      200,
      {
        "Content-Type": "application/json; charset=utf-8"
      },
      request,
      true
    );
  } catch (error) {
    return makeResponse(
      JSON.stringify({
        success: false,
        error: error.message
      }, null, 2),
      502,
      {
        "Content-Type": "application/json; charset=utf-8"
      },
      request,
      true
    );
  }
}

async function serveWebbloxFile(path, request, type) {
  return proxy(
    WEBBLOX_REPO + "/" + path,
    request,
    {
      "Content-Type": type || getMime(path),
      "Cache-Control": path === "index.html"
        ? "no-cache"
        : "public, max-age=3600"
    },
    true
  );
}

function redirect(url) {
  return new Response(null, {
    status: 302,
    headers: makeHeaders({
      Location: url
    })
  });
}

export default {
  async fetch(request, { localRelay = true } = {}) {
    try {
      if (
        request.method !== "GET" &&
        request.method !== "HEAD"
      ) {
        return makeResponse(
          "Method not allowed.",
          405,
          {
            Allow: "GET, HEAD",
            "Content-Type": "text/plain; charset=utf-8"
          },
          request
        );
      }

      const url = new URL(request.url);

      let pathname;

      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        return makeResponse(
          "Invalid URL path.",
          400,
          {},
          request
        );
      }

      if (pathname === "/wisp-tester") {
        return redirect("/wisp-tester/");
      }

      if (pathname === "/session.js") {
        const content = await readFile(new URL("./src/session.js", import.meta.url));
        return makeResponse(content, 200, {
          "Content-Type": "application/javascript; charset=utf-8",
          "Cache-Control": "no-store"
        }, request);
      }

      if (pathname.startsWith("/wisp-tester/")) {
        const file = pathname.slice("/wisp-tester/".length) || "index.html";
        if (TESTER_FILES.has(file)) {
          let content = await readFile(new URL("./src/tester/" + file, import.meta.url));
          if (file === "index.html" && DEFAULT_WISP_URL !== "/wisp/") {
            content = content.toString()
              .replace('<html lang="en">', `<html lang="en" data-relay="${DEFAULT_WISP_URL}">`)
              .replace("Use this server", "Use configured relay")
              .replace("For this site’s own <code>/wisp/</code> endpoint, the server also checks its listener directly. “Wisp detected on server” means the listener answered but the browser couldn’t confirm the public connection.",
                "This site uses the configured relay for Wisp. The test connects directly from your browser to the selected relay.");
          }
          return makeResponse(content, 200, {
            "Content-Type": getMime(file),
            "Cache-Control": "no-cache",
            "Content-Security-Policy": file === "scramjet.js"
              ? "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' data: ws: wss:"
              : "default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; base-uri 'none'; form-action 'none'"
          }, request);
        }
      }

      if (pathname === "/wisp") {
        return redirect(new URL("/wisp/", url.origin).href);
      }

      if (pathname === "/wisp/") {
        if (!localRelay) {
          return makeResponse("Use " + DEFAULT_WISP_URL + " for Wisp connections.\n", 501,
            { "Cache-Control": "no-store" }, request);
        }
        return makeResponse("Webblox Wisp server\n", 200, { "Cache-Control": "no-store" }, request);
      }

      if (
        pathname === "/" ||
        pathname === "/index.html"
      ) {
        return serveScramjetHome(request);
      }

      if (pathname === "/login") {
        if (!url.searchParams.has("token")) {
          return redirect("/#url:" + encodeURIComponent("https://www.roblox.com/login"));
        }
        const response = await serveScramjetHome(request, true);
        response.headers.set("Referrer-Policy", "no-referrer");
        return response;
      }

      if (
        pathname === "/x7q2.js" ||
        pathname === "/sw.js"
      ) {
        return proxy(
          SCRAMJET_REPO + pathname,
          request,
          {
            "Content-Type": "application/javascript; charset=utf-8",
            "Service-Worker-Allowed": "/",
            "Cache-Control": "no-cache"
          }
        );
      }

      if (pathname.startsWith("/assets/prox/")) {
        const file = pathname.slice("/assets/prox/".length);

        return serveScramjetFile(
          "assets/prox/" + file,
          request
        );
      }

      if (
        pathname === "/app.svg" ||
        pathname === "/index.svg"
      ) {
        return serveScramjetFile(
          pathname.slice(1),
          request
        );
      }

      // Compatibility aliases for bundled modules. Never proxy arbitrary CDN URLs.
      if (pathname.startsWith("/gh/")) {
        const match = /^\/gh\/hiwa1do\/scramjet-browser@(?:main|HEAD|37989f47c2153388fcd5e0ebbbe8b8412a5d9a5c)\/(.+)$/.exec(pathname);
        if (!match) return makeResponse("Not found", 404, {}, request);
        return serveScramjetFile(match[1], request);
      }

      if (pathname === "/blox") {
        const destination = new URL("/blox/", url.origin);
        destination.search = url.search;

        return redirect(destination.href);
      }

      if (pathname === "/blox/" || pathname === "/blox/index.html") {
        if (!url.searchParams.get("wisp")) {
          const destination = new URL(request.url);
          const wisp = new URL(wispURL(request));

          destination.searchParams.set("wisp", wisp.href);

          return redirect(destination.href);
        }

        return serveWebbloxFile(
          "index.html",
          request,
          "text/html; charset=utf-8"
        );
      }

      if (pathname === "/blox/host.js") {
        return serveWebbloxHost(request);
      }

      if (pathname === "/blox/controls.js") {
        const content = await readFile(new URL("./src/controls.js", import.meta.url));
        return makeResponse(content, 200, {
          "Content-Type": "application/javascript; charset=utf-8",
          "Cache-Control": "no-cache"
        }, request, true);
      }

      if (pathname === "/blox/host.css") {
        return serveWebbloxFile(
          "host.css",
          request,
          "text/css; charset=utf-8"
        );
      }

      if (pathname === "/blox/sw.js") {
        return serveWebbloxFile(
          "sw.js",
          request,
          "application/javascript; charset=utf-8"
        );
      }

      if (pathname === "/blox/epoxy.mjs") {
        return proxy(
          EPOXY_URL,
          request,
          {
            "Content-Type": "application/javascript; charset=utf-8",
            "Cache-Control": "public, max-age=3600"
          },
          true
        );
      }

      if (pathname.startsWith("/blox/engine/")) {
        return serveEngineFile(
          pathname.slice("/blox/engine/".length),
          request
        );
      }

      if (pathname === "/__engine_info") {
        return engineInfo(request);
      }

      return makeResponse(
        "Not found: " + pathname,
        404,
        {
          "Content-Type": "text/plain; charset=utf-8"
        },
        request
      );
    } catch (error) {
      return makeResponse(
        "Invalid request.",
        500,
        {
          "Content-Type": "text/plain; charset=utf-8"
        },
        request
      );
    }
  }
};
