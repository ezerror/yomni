import { build } from "esbuild";
import electron from "electron";
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const output = resolve("artifacts/desktop/browser-annotations-runtime");
await mkdir(output, { recursive: true });
const preload = resolve("out/preload/browser-page.cjs");
await readFile(preload);
const main = resolve(output, "fixture.cjs");
await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
import { app, BrowserWindow } from "electron";
import { createServer } from "node:http";
import { writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { PageAnnotations } from "./core/apps/desktop/src/main/web-preview/page-annotations";
const output = ${JSON.stringify(output)};
const preload = ${JSON.stringify(preload)};
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(read, description) {
  const deadline = Date.now() + 7000;
  while (Date.now() < deadline) { const value = await read(); if (value) return value; await delay(30); }
  throw new Error("Timed out: " + description);
}
let window, server;
const reports = [];
async function run() {
  await app.whenReady();
  server = createServer((_req, res) => { res.setHeader("Content-Type", "text/html"); res.end(
    '<!doctype html><html><head><title>Annotation fixture</title><style>body{margin:0;background:#f0f4fa;font:16px Arial}button{position:absolute;left:60px;top:70px;width:220px;height:70px;background:#3460b5;color:white;border:0;font-size:18px}section{position:absolute;left:340px;top:190px;width:260px;height:150px;background:#e9be71}</style></head><body><button id="target" onclick="window.activations++">Select this button</button><section>Region context</section><script>window.activations=0</script></body></html>'
  ); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = 'http://127.0.0.1:' + server.address().port;
  window = new BrowserWindow({ width: 800, height: 600, show: false, webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  const wc = window.webContents;
  wc.on("preload-error", (_event, path, error) => { throw new Error("Preload failed: " + path + ": " + error.message); });
  await wc.loadURL(url);
  const annotations = new PageAnnotations();
  const start = async mode => { annotations.start(wc, mode, () => assert(!wc.isDestroyed()), () => {}); await delay(100); };
  const pointer = (type, x, y, extra = {}) => wc.sendInputEvent({ type, x, y, ...extra });
  await start("element");
  pointer("mouseMove", 130, 100);
  pointer("mouseDown", 130, 100, { button: "left", clickCount: 1 });
  pointer("mouseUp", 130, 100, { button: "left", clickCount: 1 });
  const element = await until(() => annotations.state(wc)?.selection, "element screenshot");
  assert.equal(element.mode, "element");
  assert.equal(element.selector, "#target");
  assert.match(element.text, /Select this button/);
  const first = annotations.take(wc, element.token);
  assert(first && first.image.length > 100);
  await writeFile(output + "/element.png", first.image);
  assert.equal(await wc.executeJavaScript("window.activations"), 0);
  reports.push("trusted element selection captures image and context without activating the button");
  annotations.cancel(wc);
  await start("region");
  pointer("mouseMove", 330, 180);
  pointer("mouseDown", 330, 180, { button: "left", clickCount: 1 });
  pointer("mouseMove", 480, 270, { button: "left" });
  pointer("mouseUp", 610, 350, { button: "left", clickCount: 1 });
  const region = await until(() => annotations.state(wc)?.selection, "region screenshot");
  assert.equal(region.mode, "region");
  assert.deepEqual(region.bounds, { x: 330, y: 180, width: 280, height: 170 });
  const second = annotations.take(wc, region.token);
  assert(second && second.image.length > 100);
  await writeFile(output + "/region.png", second.image);
  reports.push("trusted drag selects the expected region and captures a nonempty image");
  annotations.cancel(wc);
  await start("element");
  wc.focus();
  wc.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
  wc.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
  await until(() => !annotations.state(wc)?.selecting && !annotations.state(wc)?.selection, "Escape cancellation");
  reports.push("Escape clears the active selection mode");
  await start("element");
  await wc.loadURL(url + "/next");
  assert.equal(annotations.state(wc), undefined);
  reports.push("main-frame navigation clears annotation state");
  await writeFile(output + "/result.json", JSON.stringify({ passed: true, reports }, null, 2));
}
run().then(() => { window?.destroy(); server?.close(); app.exit(0); }).catch(async error => {
  await writeFile(output + "/result.json", JSON.stringify({ passed: false, error: error.stack, reports }, null, 2));
  console.error(error); window?.destroy(); server?.close(); app.exit(1);
});
`,
  },
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["electron"],
  outfile: main,
});
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
await writeFile(resolve(output, "result.json"), "{}");
const code = await new Promise((resolveCode, reject) => {
  const child = spawn(electron, [main], {
    env,
    stdio: "inherit",
    windowsHide: true,
  });
  const timeout = setTimeout(() => {
    child.kill();
    reject(new Error("Electron annotation runtime timed out"));
  }, 35000);
  child.once("error", (error) => {
    clearTimeout(timeout);
    reject(error);
  });
  child.once("exit", (value) => {
    clearTimeout(timeout);
    resolveCode(value);
  });
});
const result = JSON.parse(
  await readFile(resolve(output, "result.json"), "utf8"),
);
if (code !== 0 || !result.passed) throw new Error(JSON.stringify(result));
console.log("PASS: " + result.reports.join("; "));
