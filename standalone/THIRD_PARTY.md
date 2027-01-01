# Bundled browser code

Original vendor files are preserved; local routing and service-worker changes
are applied by `worker.js` and `src/assets.js` when serving them.

- Scramjet browser: https://github.com/hiwa1do/scramjet-browser,
  commit `37989f47c2153388fcd5e0ebbbe8b8412a5d9a5c`.
  Includes Scramjet controller/rewriter, worker code and libcurl transport.
  The libcurl bundle includes its upstream license notices and dependency links.
- Webblox browser host: https://github.com/x8rr/webblox-built,
  commit `2a6ce05ed603c354f0dc6684b082c00ad69ebd6b`.
- Epoxy transport: https://github.com/MercuryWorkshop/epoxy-transport,
  npm package `@mercuryworkshop/epoxy-transport` version `3.0.2`, AGPL-3.0-only
  as declared by its package metadata. It bundles Epoxy TLS/WebAssembly.

`assets.lock.json` records each download URL and SHA-256 digest. Use the linked
upstream repositories for their source, notices and license terms.

Roblox engine downloads are not included in `vendor/`; the running server caches
them from Roblox's CDN in `data/` as needed. Roblox owns its engine and services.
