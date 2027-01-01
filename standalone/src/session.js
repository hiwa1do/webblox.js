const SESSION = ".ROBLOSECURITY";
const ROBLOX = "https://www.roblox.com/";

// Runs inline before loading any page resources. Keep the token only in a
// one-use closure; never copy it into generated HTML or browser storage here.
export function captureLoginToken(location, history) {
  let token = new URL(location.href).searchParams.get("token") || "";
  history.replaceState(null, "", "/");
  return () => {
    const value = token;
    token = "";
    return value;
  };
}

export function normalizeSession(raw) {
  const value = String(raw).trim().replace(/^\.ROBLOSECURITY=/i, "");
  if (!value.startsWith("_|WARNING:-DO-NOT-SHARE-THIS.") ||
      value.length > 16384 || /[\s;\x00-\x1f\x7f]/.test(value)) {
    throw new Error("Paste the complete .ROBLOSECURITY value or .ROBLOSECURITY=value.");
  }
  return value;
}

export async function applySession(controller, transport, raw, storage, { signal } = {}) {
  signal?.throwIfAborted();
  const value = normalizeSession(raw);
  if (!controller?.cookieJar || !transport) {
    throw new Error("The browser is still starting. Try again in a moment.");
  }

  // This request uses the browser's TLS transport, never the application's API.
  // Check before changing either the existing browser or launcher session.
  let timer;
  let abort;
  try {
    await Promise.race([
      (async () => {
        const response = await transport.request(
          new URL("https://users.roblox.com/v1/users/authenticated"), "GET", null,
          [["Cookie", SESSION + "=" + value]], undefined
        );
        const body = new Response(response.body);
        if (response.status !== 200) {
          await body.body?.cancel();
          throw new Error("rejected");
        }
        const account = await body.json();
        if (!Number.isSafeInteger(account.id) || account.id < 1) throw new Error("rejected");
      })(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), 15000);
      }),
      new Promise((_, reject) => {
        abort = () => reject(signal.reason);
        signal?.addEventListener("abort", abort, { once: true });
        if (signal?.aborted) abort();
      })
    ]);
  } catch {
    signal?.throwIfAborted();
    throw new Error("Could not verify this session with Roblox. Check the cookie and relay connection.");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }

  signal?.throwIfAborted();
  await controller.loadSavedCookies(true);
  signal?.throwIfAborted();
  const previous = controller.cookieJar.dump();
  const previousVersion = controller.cookieUpdatedAt;
  const cookies = [{ url: ROBLOX,
    cookie: SESSION + "=" + value + "; Domain=.roblox.com; Path=/; Secure; HttpOnly; SameSite=None" }];
  try {
    controller.applyCookieSyncEntries(cookies);
    await controller.persistCookies();
    signal?.throwIfAborted();
    if (!(controller.cookieUpdatedAt > previousVersion)) throw new Error("storage unavailable");
    await controller.propagateCookieSync(cookies);
    signal?.throwIfAborted();
    // The launcher should use this newly imported proxy session on its next launch.
    storage.removeItem("blox.manual");
  } catch {
    controller.cookieJar.load(previous);
    await controller.persistCookies();
    // Restore the worker too if persistence or another local write failed.
    const restored = Object.values(JSON.parse(previous)).filter(cookie => cookie.name === SESSION);
    const rollback = [{ url: ROBLOX,
      cookie: SESSION + "=; Domain=.roblox.com; Path=/; Secure; HttpOnly; Max-Age=0" }];
    for (const cookie of restored) {
      rollback.push({ url: ROBLOX, cookie: SESSION + "=" + cookie.value +
        "; Domain=" + cookie.domain + "; Path=" + (cookie.path || "/") + "; Secure; HttpOnly" });
    }
    await controller.propagateCookieSync(rollback).catch(() => {});
    throw new Error("Could not save this session. Check that site storage is enabled and try again.");
  }
}

export function installSessionUI({ getController, getTransport, navigate, storage = localStorage, initialToken }) {
  const style = document.createElement("style");
  style.textContent = `
    #webblox-session-options{position:fixed;top:12px;right:12px;z-index:10000;display:flex;gap:8px;max-width:calc(100vw - 24px)}
    #webblox-session-options button{padding:9px 14px;border:1px solid #777;border-radius:9px;background:#171923;color:#fff;font:14px system-ui;cursor:pointer}
    #webblox-session{width:min(420px,calc(100vw - 32px));box-sizing:border-box;border:1px solid #777;border-radius:14px;padding:24px;background:#171923;color:#fff;font:15px/1.5 system-ui}
    #webblox-session::backdrop{background:#0009}
    #webblox-session h2{margin:0 0 12px;font-size:21px}
    #webblox-session p{margin:10px 0}
    #webblox-session input{display:block;box-sizing:border-box;width:100%;margin:8px 0 14px;padding:11px;border:1px solid #999;border-radius:7px;background:#fff;color:#111;font:16px system-ui}
    #webblox-session button{padding:9px 14px;border:1px solid #999;border-radius:7px;font:14px system-ui;cursor:pointer}
    #webblox-session .session-actions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px}
    #webblox-session-status{overflow-wrap:anywhere}
  `;
  document.head.append(style);
  const open = document.createElement("button");
  open.id = "webblox-session-open";
  open.type = "button";
  open.textContent = "Cookie sign-in";
  const options = document.createElement("nav");
  options.id = "webblox-session-options";
  options.setAttribute("aria-label", "Sign-in options");
  const normal = document.createElement("button");
  normal.type = "button";
  normal.textContent = "Roblox sign-in";
  options.append(normal, open);
  const dialog = document.createElement("dialog");
  dialog.id = "webblox-session";
  dialog.setAttribute("aria-labelledby", "webblox-session-title");
  dialog.innerHTML = `<form novalidate autocomplete="off">
    <h2 id="webblox-session-title">Sign in with a Roblox cookie</h2>
    <p>Use a cookie, or choose Sign in on Roblox to use Roblox’s regular login page.</p>
    <label for="webblox-session-cookie">.ROBLOSECURITY</label>
    <input id="webblox-session-cookie" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="16400" aria-describedby="webblox-session-note webblox-session-status" required>
    <p id="webblox-session-note">Treat this cookie like your password. It is saved in this browser’s site storage and used for Roblox requests through this site’s configured Wisp relay.</p>
    <p id="webblox-session-status" role="status" aria-live="polite"></p>
    <div class="session-actions"><button type="button" data-cancel>Cancel</button><button type="button" data-normal>Sign in on Roblox</button><button type="submit">Sign in</button></div>
  </form>`;
  document.body.append(options, dialog);
  const form = dialog.querySelector("form");
  const input = dialog.querySelector("input");
  const status = dialog.querySelector('[role="status"]');
  const submit = dialog.querySelector('[type="submit"]');
  let busy = false;
  let current;
  function cancel() {
    current?.abort();
    input.value = "";
    dialog.close();
  }
  async function normalSignIn() {
    const pending = current?.pending;
    cancel();
    // Let any in-progress cookie write roll back before navigating the proxy.
    await pending;
    try { storage.removeItem("blox.manual"); } catch {}
    navigate("https://www.roblox.com/login");
  }
  normal.onclick = normalSignIn;
  dialog.querySelector("[data-normal]").onclick = normalSignIn;
  open.onclick = () => { status.textContent = ""; dialog.showModal(); input.focus(); };
  dialog.querySelector("[data-cancel]").onclick = cancel;
  dialog.addEventListener("cancel", cancel);
  dialog.addEventListener("close", () => { input.value = ""; });
  async function signIn(raw, waitForBrowser = false) {
    if (busy) return;
    input.value = "";
    busy = true;
    const attempt = new AbortController();
    current = attempt;
    const finished = Promise.withResolvers();
    attempt.pending = finished.promise;
    submit.disabled = true;
    submit.textContent = "Checking…";
    status.textContent = "Checking your session with Roblox…";
    try {
      normalizeSession(raw);
      if (waitForBrowser) {
        status.textContent = "Starting the browser to sign in…";
        const deadline = Date.now() + 60000;
        while (!getController() || !getTransport()) {
          attempt.signal.throwIfAborted();
          if (Date.now() >= deadline) throw new Error("The browser could not start. Reload and try Cookie sign-in.");
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        status.textContent = "Checking your session with Roblox…";
      }
      await applySession(getController(), getTransport(), raw, storage, { signal: attempt.signal });
      status.textContent = "Session accepted. Opening Roblox…";
      navigate(ROBLOX);
      dialog.close();
    } catch (error) {
      if (!attempt.signal.aborted) status.textContent = error.message;
    } finally {
      busy = false;
      current = null;
      submit.disabled = false;
      submit.textContent = "Sign in";
      finished.resolve();
    }
  }
  form.onsubmit = event => {
    event.preventDefault();
    void signIn(input.value);
  };
  if (initialToken !== undefined) {
    dialog.showModal();
    void signIn(initialToken, true);
    initialToken = undefined;
  }
}
