import assert from "node:assert/strict";
import { createServer } from "node:http";
import { chromium } from "playwright";
import app from "../api/index.js";

// Model proxy startup and navigation; no real account or authentication request.
const upstream = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style></style></head><body>
<main id="proxy"></main><script>
var W1SP_ENDPOINTS = ['wss://old.example/'];
var saved = localStorage.getItem('pzW1sp');
var controller=null,proxyTransport=null,tabs=[],pendingUrl=null,PROXY_HOME='';
window.appliedSessions=0;
function enterBareMode() {}
function toast(message) {window.toastMessage=message;}
function navigate(url) {window.lastNavigation=url;document.getElementById('proxy').textContent=url;}
function createTab(url) {return {frame: controller.createFrame(iframe),};}
function handleHashTarget() {
  if(location.hash.startsWith('#url:')) pendingUrl=decodeURIComponent(location.hash.slice(5));
}
function initProxy() {
  if(window.starting) return;
  window.starting=true;
  setTimeout(()=>{
    controller={cookieUpdatedAt:1,cookieJar:{dump:()=> '{}',load(){}},
      loadSavedCookies:async()=>{},applyCookieSyncEntries(){window.appliedSessions++;},
      async persistCookies(){this.cookieUpdatedAt++;},async propagateCookieSync(){}};
    proxyTransport={request:()=>window.holdChecks?new Promise(resolve=>{window.finishCheck=()=>resolve({status:200,body:'{"id":123}'});}):Promise.resolve({status:window.rejectCheck?401:200,body:'{"id":123}'})};
    tabs.push({});
    var first = pendingUrl || PROXY_HOME;
    navigate(first);
    window.ready=true;
  },100);
}
function boot() {
  handleHashTarget();
  initProxy();
}
boot();
</script></body></html>`;
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => new Response(upstream);
const server = createServer(async (req, res) => {
  const response = await app.fetch(new Request("http://" + req.headers.host + req.url));
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({ headless: true });
const origin = "http://127.0.0.1:" + server.address().port;
const cookie = "_|WARNING:-DO-NOT-SHARE-THIS.browser-session-fixture";
const errors = [];
try {
  const page = await browser.newPage();
  page.on("pageerror", error => errors.push(error.message));
  const dialog = page.getByRole("dialog");
  const open = page.getByRole("button", { name: "Cookie sign-in", exact: true });
  const input = page.getByLabel(".ROBLOSECURITY", { exact: true });
  const submit = page.getByRole("button", { name: "Sign in", exact: true });
  await page.goto(origin + "/login");
  await page.waitForFunction(() => window.lastNavigation === "https://www.roblox.com/login");
  assert.equal(await dialog.isVisible(), false);
  await open.click();
  await page.getByRole("button", { name: "Sign in on Roblox", exact: true }).click();
  assert.equal(await dialog.isVisible(), false);
  assert.equal(await page.evaluate(() => window.lastNavigation), "https://www.roblox.com/login");

  await page.goto(origin);
  await page.waitForFunction(() => window.ready);
  await page.getByRole("button", { name: "Roblox sign-in", exact: true }).click();
  await page.waitForFunction(() => window.lastNavigation === "https://www.roblox.com/login");
  await open.click();
  await input.fill(cookie);
  await submit.click();
  await page.waitForFunction(() => window.appliedSessions === 1 && !document.querySelector('dialog').open);
  assert.equal(await page.evaluate(() => window.lastNavigation), "https://www.roblox.com/");
  assert.equal(await input.inputValue(), "");

  // Switching away from a stalled validation must not import its late response.
  await page.goto(origin);
  await page.waitForFunction(() => window.ready);
  await page.evaluate(() => { window.holdChecks = true; localStorage.setItem('blox.manual', '1'); });
  await open.click();
  await input.fill(cookie);
  await submit.click();
  await page.waitForFunction(() => !!window.finishCheck);
  const normal = page.getByRole("button", { name: "Sign in on Roblox", exact: true });
  assert.equal(await normal.isEnabled(), true);
  await normal.click();
  await page.waitForFunction(() => window.lastNavigation === "https://www.roblox.com/login");
  await page.evaluate(() => window.finishCheck());
  assert.equal(await page.evaluate(() => window.appliedSessions), 0);
  assert.equal(await page.evaluate(() => localStorage.getItem('blox.manual')), null);

  await page.goto(origin + "/login?token=" + encodeURIComponent(cookie));
  await page.waitForFunction(() => window.appliedSessions === 1 && !document.querySelector('dialog').open);
  assert.equal(page.url(), origin + "/");
  await page.goto(origin + "/login?token=invalid");
  await page.getByRole("status").filter({ hasText: "Paste the complete" }).waitFor();
  await page.getByRole("button", { name: "Sign in on Roblox", exact: true }).click();
  await page.waitForFunction(() => window.lastNavigation === "https://www.roblox.com/login");
  for (const width of [320, 375, 768, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await open.click();
    const bounds = await dialog.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width);
    assert.ok(await page.evaluate(() => document.querySelector('dialog').scrollWidth <= document.querySelector('dialog').clientWidth));
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
  }
  assert.deepEqual(errors, []);
  console.log("Session browser checks passed: normal /login, both login buttons, cookie import, URL import, cancellation of late validation, invalid-token fallback and mobile layout.");
} finally {
  await browser.close();
  server.close();
  globalThis.fetch = originalFetch;
}
