import { build } from "esbuild";
import { mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { spawn } from "node:child_process";
import electron from "electron";

const lifecycleOnly = process.argv.includes("--window-lifecycle-only");
const output = resolve(
  "artifacts/desktop/browser-extension-compat-runtime" +
    (lifecycleOnly ? "-window-lifecycle" : ""),
);
await mkdir(output, { recursive: true });
const entry = join(output, "probe.cjs");
await build({
  stdin: {
    contents: `
import { app, session, BrowserWindow } from "electron";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import assert from "node:assert/strict";
import { BrowserExtensions } from ${JSON.stringify(resolve("../../plugins/browser/tests/native-extension-owner-fixture.ts"))};
import { extensionPage } from ${JSON.stringify(resolve("src/main/web-preview/browser-extensions.ts"))};
import { BrowserExtensionRuntime } from ${JSON.stringify(resolve("src/main/web-preview/browser-extension-runtime.ts"))};
(async () => {
const output = ${JSON.stringify(output)};
const result = { checks: [], errors: [], warnings: [], popupText: "", unhandledRejections: [] };
process.on("unhandledRejection", reason => result.unhandledRejections.push(String(reason?.stack || reason)));
const root = await mkdtemp(join(tmpdir(), "yomni-compat-"));
result.profileRoot = root;
app.setPath("userData", join(root, "profile"));
app.commandLine.appendSwitch("disable-gpu");
const deadline = setTimeout(() => app.exit(2), 90000);
app.on("window-all-closed", () => {});
await app.whenReady();
const ses = session.fromPartition("persist:compat");
ses.serviceWorkers.on("console-message", (_event, detail) => {
  if (detail.level >= 3) result.errors.push(detail.message);
  else if (detail.level === 2) result.warnings.push(detail.message);
});
// Same protocol guard as the host: native DNR must coexist with this listener.
ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !["http:","https:","chrome-extension:","data:","blob:","ws:","wss:"].includes(new URL(details.url).protocol) }));
const tabs = new Map();
let active;
const server = createServer((_req,res) => res.end("<!doctype html><title>Compatibility probe</title><p>Local test page</p>"));
await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
const url = "http://127.0.0.1:" + server.address().port + "/";
const runtime = new BrowserExtensionRuntime(ses, {
  assert() {},
  url(value) { if (!/^(https?:|chrome-extension:|about:blank)/.test(value)) throw new Error("Blocked URL"); return value; },
  async createTab(details) {
    const win = new BrowserWindow({show:false,webPreferences:{session:ses,sandbox:true,contextIsolation:true}});
    tabs.set(win.webContents.id,win);
    runtime.extensions.addTab(win.webContents,win);
    if (details.active !== false) { active = win; runtime.extensions.selectTab(win.webContents); }
    await win.loadURL(details.url || "about:blank");
    return [win.webContents,win];
  },
  selectTab(contents) { active=tabs.get(contents.id); },
  removeTab(contents) { const win=tabs.get(contents.id); tabs.delete(contents.id); if(win&&!win.isDestroyed()) win.destroy(); },
});
try {
  const page = new BrowserWindow({show:false,webPreferences:{session:ses,sandbox:true,contextIsolation:true}});
  tabs.set(page.webContents.id,page); active=page;
  runtime.extensions.addTab(page.webContents,page);
  await page.loadURL(url);
  const store = runtime.extensions.ctx.store;
  await assert.rejects(store.removeWindow(page), /Window is not extension-owned/);
  assert(!page.isDestroyed(), "A live application window must remain open");
  result.checks.push("live application window removal denied");
  const closedHost = new BrowserWindow({show:false,webPreferences:{session:ses,sandbox:true,contextIsolation:true}});
  runtime.extensions.addTab(closedHost.webContents, closedHost);
  closedHost.destroy();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(result.unhandledRejections, [], "Native host window closure must not reject");
  assert(!store.windows.has(closedHost), "Closed host window must leave the extension registry");
  assert(!page.isDestroyed(), "A different host window must remain open");
  result.checks.push("closed application window notification completes");
  const owned = await store.createWindow({}, {url:"about:blank",focused:false});
  owned.hide();
  const ownedClosed = new Promise(resolve => owned.once("closed", resolve));
  await store.removeWindow(owned);
  await ownedClosed;
  await new Promise(resolve => setImmediate(resolve));
  assert(owned.isDestroyed(), "An extension-owned window must close normally");
  assert.deepEqual(result.unhandledRejections, [], "Owned window closure must not reject");
  result.checks.push("extension-owned window closes normally");
  if (!${JSON.stringify(lifecycleOnly)}) {
  const manager = new BrowserExtensions(join(root,"extensions"));
  const id="bgnkhhnnamicmpeenaelnjfhikgbkllg";
  await manager.install(ses,{source:"store",id},{approve:async()=>true});
  result.checks.push("real AdGuard installed");
  // Allow first-install rules and background listeners to initialize.
  await new Promise(resolve=>setTimeout(resolve,12000));
  runtime.extensions.selectTab(page.webContents); active=page;
  const popup = new BrowserWindow({show:false,width:380,height:600,webPreferences:{session:ses,sandbox:true,contextIsolation:true}});
  popup.webContents.on("console-message", detail => { if(detail.level === "error") result.errors.push(detail.message); });
  await popup.loadURL(extensionPage(ses,id));
  for(let i=0;i<30;i++) {
    result.popupText=await popup.webContents.executeJavaScript("document.body.innerText");
    if(result.popupText.includes("127.0.0.1")) break;
    await new Promise(resolve=>setTimeout(resolve,500));
  }
  assert(result.popupText.includes("127.0.0.1"), "Popup must resolve the actual active page");
  result.checks.push("popup main screen and active tab");
  await writeFile(join(output,"popup.png"),(await popup.webContents.capturePage()).toPNG());
  const originalTabs=tabs.size;
  await popup.webContents.executeJavaScript("chrome.tabs.create({url:"+JSON.stringify(url+"created")+",active:false})");
  assert(tabs.size===originalTabs+1,"tabs.create must reach host callback");
  result.checks.push("extension tabs.create");
  await popup.webContents.executeJavaScript("chrome.windows.remove("+page.id+")");
  assert(!page.isDestroyed(),"Extension must not close application shell");
  result.checks.push("application window removal denied");
  await popup.webContents.executeJavaScript('chrome.declarativeNetRequest.updateSessionRules({addRules:[{id:2000000001,priority:2147483647,action:{type:"block"},condition:{urlFilter:"/yomni-ad-probe",resourceTypes:["xmlhttprequest"]}}]})');
  result.ruleState=await popup.webContents.executeJavaScript('(async()=>{const r=await chrome.declarativeNetRequest.getSessionRules();return {probe:r.find(x=>x.id===2000000001),count:r.length,maxPriority:Math.max(...r.map(x=>x.priority||1))}})()');
  const blocked=await page.webContents.executeJavaScript('fetch("/yomni-ad-probe").then(()=>false,()=>true)');
  result.blockedWithHostGuard=blocked;
  ses.webRequest.onBeforeRequest(null);
  result.blockedWithoutHostGuard=await page.webContents.executeJavaScript('fetch("/yomni-ad-probe?second",{cache:"no-store"}).then(()=>false,()=>true)');
  ses.webRequest.onBeforeRequest({urls:["file://*/*"]},(details,callback)=>callback({cancel:true}));
  result.blockedWithNarrowGuard=await page.webContents.executeJavaScript('fetch("/yomni-ad-probe?third",{cache:"no-store"}).then(()=>false,()=>true)');
  result.capabilities = { nativeDnrBlocking: result.blockedWithoutHostGuard };
  result.checks.push("native DNR capability measured (see capabilities)");
  popup.destroy();
  await manager.remove(ses,id);
  result.checks.push("uninstall");
  }
  result.ok=true;
} catch(error) { result.failure=String(error.stack||error); result.ok=false; }
finally {
  for (const extension of ses.extensions.getAllExtensions()) ses.extensions.removeExtension(extension.id);
  runtime.closeWindows();
  for(const win of BrowserWindow.getAllWindows()) if(!win.isDestroyed()) win.destroy();
  await new Promise(resolve => setImmediate(resolve));
  if (result.unhandledRejections.length) { result.ok=false; result.failure ??= "Window close notification rejected"; }
  server.close();
  await writeFile(join(output,"result.json"),JSON.stringify(result,null,2));

  clearTimeout(deadline);
  console.log(JSON.stringify(result));
  app.exit(result.ok?0:1);
}
})().catch(error=>{console.error(error);app.exit(1)});
`,
    resolveDir: process.cwd(),
    sourcefile: "compat-probe.ts",
    loader: "ts",
  },
  outfile: entry,
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["electron", "electron-chrome-extensions"],
});
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, [entry], {
  env,
  windowsHide: true,
  stdio: ["ignore", "pipe", "pipe"],
});
const logs = [];
child.stdout.on("data", (data) => logs.push(data.toString()));
child.stderr.on("data", (data) => logs.push(data.toString()));
const code = await new Promise((resolve, reject) => {
  child.on("error", reject);
  child.on("exit", resolve);
});
await writeFile(join(output, "runtime.log"), logs.join(""));
console.log(`Compatibility probe exit ${code}; evidence: ${output}`);
const result = JSON.parse(await readFile(join(output, "result.json"), "utf8"));
await rm(result.profileRoot, {
  recursive: true,
  force: true,
  maxRetries: 10,
  retryDelay: 100,
});
process.exitCode = code ?? 1;
