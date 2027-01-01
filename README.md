# webblox.js

Webblox runs as a standalone Node.js web app. One server handles the browser UI,
game assets and an optional WebSocket relay at `/wisp/`. Scramjet and game
launches use `wss://overcloaked.org/wisp/` by default. No Cloudflare account or
Worker deployment is required.

For the version that hosts Scramjet, browser dependencies and Wisp locally,
see [standalone/README.md](standalone/README.md).

## Run locally

Install Node.js 24. From the project directory, run

```sh
npm ci
npm start
```

Open [http://127.0.0.1:8787/](http://127.0.0.1:8787/) and keep the server running.
Use a dedicated browser origin because the app registers a service worker at
the site root. If you previously ran another build on the same origin, clear
its site data before switching.

Engine patch configuration is downloaded completely and validated before being
served. Failed downloads are retried, and only valid JSON is cached for the
selected engine version. Failed engine asset responses are never cached.

The app needs internet access. It loads Scramjet, Webblox and Epoxy from
jsDelivr and retrieves the client version and engine files from Roblox.
The browser uses Overcloaked for Wisp by default. The local relay remains
available for diagnostics.

## Optional cookie sign-in

Select **Roblox sign-in** in the top-right corner, or open `/login`, to use
Roblox's regular login page through the proxy. Select **Cookie sign-in** to paste
your own `.ROBLOSECURITY` cookie value (or `.ROBLOSECURITY=value`). The cookie
dialog also has **Sign in on Roblox**, which cancels a pending cookie check
and opens the normal login page. The cookie is checked with Roblox through
the browser's transport before replacing the current session, then the Roblox
page reloads with that account. Game launches use the same imported session.

Treat the cookie like a password. It is saved in this browser's site storage;
the form does not submit it to this app's HTTP server or put it in a URL.
Use Roblox's sign-out controls to sign out, or clear this site's data to remove
its locally saved sessions. The cookie input is cleared on submit and cancel.

You can also open `/login?token=URL_ENCODED_COOKIE` to import a session
automatically. URL-encode the complete cookie value with `encodeURIComponent`
when building the link. The page immediately replaces its address with `/`,
waits for the browser transport, validates the cookie and opens Roblox. An
invalid cookie shows the sign-in dialog so you can retry.

Token URLs send the cookie to the hosting platform in the initial request and
may appear in request logs or browser history. The response uses `no-store`
and `Referrer-Policy: no-referrer`, and never reflects the token into its HTML.
The **Cookie sign-in** password field avoids putting the cookie in a URL.

## Scramjet Wisp tester

Open the [local tester](http://127.0.0.1:8787/wisp-tester/) or append
`/wisp-tester/` to your app’s address. Enter a website or Wisp endpoint and
select **Test URL**. A bare website address checks `/wisp/` first and then
`/` if needed. Use **Use this server** for the relay configured in Webblox.

**Scramjet HTTPS** is the default test. After a valid Wisp greeting, it uses
the same libcurl transport as Webblox’s Scramjet browser to fetch its service
worker script from jsDelivr through the selected relay. The test checks for
HTTP 200 and expected script contents without executing the response.
Scramjet adds a trailing slash and uses `wss://` on HTTPS pages. A pass
confirms that this request worked. Other destinations may behave differently.

**Greeting only** checks the first [Wisp v1](https://github.com/MercuryWorkshop/wisp-protocol/blob/main/protocol.md)
or [v2](https://github.com/MercuryWorkshop/wisp-protocol/blob/v2/protocol.md)
packet and closes the socket without opening a proxy stream. This mode
preserves explicit WebSocket URLs, including query parameters. Each attempt
has a configurable timeout. **Connection details** shows the results and
timings with query values hidden.

[Run the local Scramjet test](http://127.0.0.1:8787/wisp-tester/?check=self)
or append `/wisp-tester/?check=self` to your hosted site. For the app’s own
`/wisp/` endpoint, the server also checks its local listener. **Wisp detected
on server** means the server answered internally but the browser could not
verify the connection. Only a successful browser transport test earns
**Works with Scramjet**.

## Hosting

### Deploy to Vercel

Import this repository into Vercel with the repository root as the **Root
Directory** and **Other** as the framework preset. Keep the build and output
settings from `vercel.json`; no environment variables are required. Deploy
using the dashboard, or run `npx vercel` for a preview and `npx vercel --prod`
for production.

The Vercel entry point is `api/index.js`. All app paths are routed to this
Node.js function, including service workers, `/blox/` and engine assets. The
`public` directory is intentionally empty; application source files are not
published as static assets. Tester files are explicitly included in the
function bundle. Large engine responses retain streaming to avoid Vercel's
4.5 MB limit for non-streamed responses. Fluid compute should remain enabled
for the configured 300-second function duration.

Browser proxy and game traffic uses `wss://overcloaked.org/wisp/` by default.
Vercel cannot host the optional WebSocket relay: `/wisp/` returns an explanatory
501 response, and the tester's **Use Overcloaked** button checks the external
relay directly. Custom Wisp URLs must point to an external relay. No
`PUBLIC_ORIGIN` setting is needed on Vercel.

After deployment, open `/`, launch a game through `/blox/?placeId=123`, and
visit `/wisp-tester/?check=self` to test Overcloaked from your browser. External
CDN, Roblox and Overcloaked availability still affects the app; asset downloads
consume your Vercel bandwidth and function usage.

See Vercel's [Node.js runtime documentation](https://vercel.com/docs/functions/runtimes/node-js)
and [function limits](https://vercel.com/docs/functions/limitations).

### Standalone Node.js / Codespaces

Use a Node.js host that supports long-lived WebSocket connections and outbound
TCP to run the optional local relay. Set `HOST` and `PORT` to change
the listening interface and port. For example, in a private container network

```sh
HOST=0.0.0.0 PORT=3000 npm start
```

For remote browsers, serve the site over HTTPS so service workers work. At your
reverse proxy, forward WebSocket upgrades for `/wisp/`, set `X-Forwarded-Proto`
to `https` and preserve the original Host or set `X-Forwarded-Host` to it.
Overwrite client-supplied forwarding headers. The browser will use `wss://`.

In GitHub Codespaces, leave port 8787 private and open it in a browser from
the Ports tab while signed in. Use the forwarded HTTPS address. The server
recognizes the local Host and Origin that the Codespaces tunnel sends during
WebSocket upgrades using the current Codespace name, forwarding domain and port.
No `PUBLIC_ORIGIN` setting is needed for Codespaces.

If another proxy rewrites the host and drops forwarding headers, set the exact
public origin when starting the app, for example

```sh
PUBLIC_ORIGIN=https://app.example.com npm start
```

If the relay fails, check the server terminal for a rejected browser origin.
A successful WebSocket handshake for `/wisp/` shows status 101 in the browser
Network panel. Opening that path as a regular page only tests HTTP.

Keep access private. The relay makes outbound connections from your server.
Protect both HTTP and WebSocket routes with access controls before exposing
the port. The origin check alone does not authenticate users.

## Tests

Run `npm test` for local HTTP and WebSocket integration tests. Upstream
responses are mocked, so the tests do not require Roblox access.

For the mouse and keyboard browser checks, run `npx playwright install --with-deps chromium`
once, then `npm run test:controls`. These checks use a local canvas and real
browser pointer lock without signing in or joining an experience.

Run `npm run test:session` to check normal-login navigation, cookie import,
switching login methods, cancellation and the mobile layout with fake sessions.

Right-button camera capture releases when the button comes up, including quick
clicks and releases outside the canvas. Locks already active before the
right-button press remain active for first-person and Shift Lock. Escape,
switching tabs/windows, and focusing chat release held inputs to avoid stuck
movement. Wheel zoom and right-click menus are contained to the game canvas;
Roblox's engine still controls camera sensitivity, bindings and camera modes.

## Projects used

- [Webblox](https://github.com/x8rr/webblox-built)
- [Scramjet](https://github.com/MercuryWorkshop/scramjet)
- [wisp.js](https://github.com/hiwa1do/wisp.js)
- [scramjet-browser](https://github.com/hiwa1do/scramjet-browser)
