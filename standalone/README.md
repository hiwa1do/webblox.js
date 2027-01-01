# Webblox standalone

An independent copy of Webblox with local Scramjet, libcurl, Epoxy, Webblox UI,
service workers and the Wisp relay. Both normal Roblox login and cookie sign-in,
token URLs, game launches and the mouse-control fixes are included.

The `vendor/` directory contains the browser dependencies. The server does not
fetch application code from jsDelivr while running, and the browser does not
fall back to a CDN. `assets.lock.json` pins upstream revisions, file sizes and
SHA-256 hashes. No files from the parent project are required.

## Run

Use Node.js 24:

```sh
cd standalone
npm ci
npm run setup:check
npm start
```

Open `http://127.0.0.1:8787/`. If the vendor files are missing, run `npm run setup`
once to download and verify them. Normal `/login` and `/login?token=...` behave
like the main version. Token URLs can appear in the host's request logs; the
cookie form avoids putting a session in a URL.

The default relay is this server's `/wisp/`, using `ws://` locally and `wss://`
on an HTTPS deployment. To use an external relay instead:

```sh
WISP_URL=wss://overcloaked.org/wisp/ npm start
```

## Roblox engine cache

Roblox is an online service. Accounts, websites, game servers and game content
still require network access to Roblox. Hosting the application locally does
not make Roblox work offline.

On first use, the server fetches and pins Roblox's current engine version in
`data/engine-version.json`. Engine assets download into `data/engine/<version>/`
before being served. Later requests, including byte ranges, stream from disk.
Concurrent requests share downloads, incomplete downloads are discarded, and
patch configuration is validated before it enters the cache. Files for different
engine versions are kept separately.

Optionally warm the main engine files before opening a game:

```sh
npm run engine:prefetch
```

This downloads a large WebAssembly binary; additional fonts, shaders and engine
content are cached as games request them. To select a newer Roblox engine, run
`npm run engine:update` and restart the server. Existing cache files are kept.
Set `CACHE_DIR` to an absolute directory on a persistent volume if needed.

## Hosting

Use a Node.js server/container with outbound TCP, persistent disk and WebSocket
upgrade support. Serve remote browsers over HTTPS so service workers work.
For a container, run `HOST=0.0.0.0 PORT=8787 npm start`. Forward WebSocket upgrades
for `/wisp/`, preserve the Host and set `X-Forwarded-Proto: https`. If your proxy
rewrites the public origin, set `PUBLIC_ORIGIN=https://your-domain.example`.
Codespaces forwarding is recognized automatically.

Keep the relay private or put authentication in front of both the HTTP and
WebSocket routes. The origin check is not user authentication. This version's
local relay and persistent cache require a regular Node.js host; use the parent
project for its Vercel configuration.

## Checks and upstream sources

`npm test` checks local hosting, ranges, disk caching and the relay. For real
browser pointer-lock checks, install Chromium once with
`npx playwright install --with-deps chromium`, then run `npm run test:controls`.
`npm run setup:check` checks every vendored file without network access.

See [THIRD_PARTY.md](THIRD_PARTY.md) and `assets.lock.json` for sources and versions.
