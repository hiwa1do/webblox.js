import assert from "node:assert/strict";
import { createServer } from "node:http";
import { chromium } from "playwright";
import app from "../api/index.js";

const fixture = `<!doctype html><style>
canvas{display:block;width:600px;height:300px;background:#ddd}body{height:2000px}
</style><canvas id="canvas" tabindex="-1"></canvas><textarea id="chat"></textarea><button id="outside">Outside</button>
<script type="module">
import {installGameControls} from '/blox/controls.js';
const canvas=document.querySelector('canvas');
window.events=[];window.errors=[];
if(location.search==='?deferred') {
  Object.defineProperty(document,'pointerLockElement',{configurable:true,value:null});
  document.exitPointerLock=()=>{
    Object.defineProperty(document,'pointerLockElement',{configurable:true,value:null});
    document.dispatchEvent(new Event('pointerlockchange'));
  };
  canvas.requestPointerLock=()=>new Promise(resolve=>{
    window.finishLock=()=>{
      Object.defineProperty(document,'pointerLockElement',{configurable:true,value:canvas});
      document.dispatchEvent(new Event('pointerlockchange'));resolve();
    };
  });
}
window.dispose=installGameControls(canvas);
for(const name of ['mousedown','mouseup','keydown','keyup']) {
  window.addEventListener(name,event=>events.push({type:name,button:event.button,key:event.key,buttons:event.buttons}));
}
canvas.addEventListener('mousedown',event=>{
  if(event.button===2 || (window.persistent && event.button===0)) {
    canvas.requestPointerLock()?.catch(error=>errors.push(error.message));
  }
});
window.ready=true;
</script>`;

const server = createServer(async (req, res) => {
  if (req.url.startsWith("/blox/controls.js")) {
    const response = await app.fetch(new Request("http://" + req.headers.host + req.url));
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } else res.writeHead(200, { "Content-Type": "text/html" }).end(fixture);
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({ headless: true });
const origin = "http://127.0.0.1:" + server.address().port;
let checks = 0;
const errors = [];
async function pageFor(path = "/") {
  const page = await browser.newPage();
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(origin + path);
  await page.waitForFunction(() => window.ready);
  await page.mouse.move(150, 150);
  return page;
}
async function locked(page, expected) {
  await page.waitForFunction(expected => !!document.pointerLockElement === expected, expected);
  checks++;
}
try {
  // Reproduce an engine that requests a lock on right-down and never exits it.
  let page = await pageFor();
  await page.mouse.down({ button: "right" });
  await locked(page, true);
  await page.keyboard.down("w");
  await page.mouse.move(180, 180);
  await page.mouse.up({ button: "right" });
  await locked(page, false);
  assert.equal(await page.evaluate(() => events.filter(e => e.type === "keyup" && e.key === "w").length), 0);
  await page.keyboard.up("w");
  assert.equal(await page.evaluate(() => events.filter(e => e.type === "mouseup" && e.button === 2).length), 1);
  await page.mouse.down({ button: "right" });
  await locked(page, true);
  await page.mouse.up({ button: "right" });
  await locked(page, false);
  await page.close();

  // A lock already active for first-person/shift-lock survives an RMB release.
  page = await pageFor();
  await page.evaluate(() => { window.persistent = true; });
  await page.mouse.click(150, 150);
  await locked(page, true);
  await page.mouse.down({ button: "right" });
  await page.mouse.up({ button: "right" });
  assert.equal(await page.evaluate(() => !!document.pointerLockElement), true);
  await page.keyboard.press("Escape");
  await locked(page, false);
  await page.close();

  // Requests completing after mouseup must release; stale re-requests are ignored.
  page = await pageFor("/?deferred");
  await page.mouse.down({ button: "right" });
  await page.mouse.up({ button: "right" });
  await page.evaluate(() => finishLock());
  await locked(page, false);
  await page.evaluate(() => document.querySelector('canvas').requestPointerLock());
  await locked(page, false);
  await page.close();

  // Releases outside the canvas still reach canvas handlers exactly once.
  page = await pageFor();
  await page.mouse.down();
  await page.mouse.move(700, 500);
  await page.mouse.up();
  assert.equal(await page.evaluate(() => events.filter(e => e.type === "mouseup" && e.button === 0).length), 1);
  checks++;
  await page.close();

  page = await pageFor();
  await page.mouse.click(150, 150);
  await page.keyboard.down("w");
  await page.mouse.down({ button: "right" });
  await locked(page, true);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await locked(page, false);
  assert.equal(await page.evaluate(() => events.filter(e => e.type === "keyup" && e.key === "w").length), 1);
  assert.equal(await page.evaluate(() => events.filter(e => e.type === "mouseup" && e.button === 2).length), 1);
  await page.keyboard.up("w");
  await page.mouse.up({ button: "right" });
  await page.close();
  checks++;

  page = await pageFor();
  const result = await page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    canvas.focus();
    const wheel = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 100 });
    canvas.dispatchEvent(wheel);
    const menu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    canvas.dispatchEvent(menu);
    const outsideMenu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    document.querySelector("#outside").dispatchEvent(outsideMenu);
    const jump = new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true, cancelable: true });
    canvas.dispatchEvent(jump);
    document.querySelector("#chat").focus();
    const chat = new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true, cancelable: true });
    document.querySelector("#chat").dispatchEvent(chat);
    return { wheel: wheel.defaultPrevented, menu: menu.defaultPrevented,
      outsideMenu: outsideMenu.defaultPrevented, jump: jump.defaultPrevented, chat: chat.defaultPrevented,
      jumpReleased: events.some(e => e.type === "keyup" && e.key === " ") };
  });
  assert.deepEqual(result, { wheel: true, menu: true, outsideMenu: false, jump: true, chat: false, jumpReleased: true });
  await page.getByRole("textbox").fill("wasd space and arrows work in chat");
  checks++;
  await page.close();
  assert.deepEqual(errors, []);
  console.log(`Passed ${checks} browser control checks (real pointer lock, rapid release, existing lock, focus cleanup, chat and canvas defaults).`);
} finally {
  await browser.close();
  server.close();
}
