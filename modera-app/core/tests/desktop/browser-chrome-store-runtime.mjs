import { build } from "esbuild";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import electron from "electron";
import JSZip from "jszip";
import { createHash } from "node:crypto";

const root = await mkdtemp(join(tmpdir(), "modera-chrome-store-"));
const output = resolve("artifacts/desktop/browser-chrome-store-runtime");
await mkdir(output, { recursive: true });
const key = Buffer.from("store-runtime-fixture-public-key");
const id = createHash("sha256")
  .update(key)
  .digest("hex")
  .slice(0, 32)
  .replace(/[0-9a-f]/g, (c) => String.fromCharCode(97 + parseInt(c, 16)));
const zip = new JSZip();
zip.file(
  "manifest.json",
  JSON.stringify({
    manifest_version: 3,
    name: "Store runtime fixture",
    version: "1.0.0",
    permissions: ["storage"],
  }),
);
const header = Buffer.alloc(16);
header.write("Cr24");
header.writeUInt32LE(2, 4);
header.writeUInt32LE(key.length, 8);
await writeFile(
  join(root, "fixture.crx"),
  Buffer.concat([header, key, await zip.generateAsync({ type: "nodebuffer" })]),
);
const preload = join(root, "preload.cjs");
await build({
  entryPoints: [resolve("core/apps/desktop/src/preload/browser-page.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["electron"],
  outfile: preload,
});
const main = join(root, "main.cjs");
const fixture = `<!doctype html><html><head><title>Store fixture</title><script>
window.initialStoreBridge=!!chrome.webstorePrivate;
window.events=[]; window.results=[];
chrome.management.onInstalled.addListener(e=>events.push('installed:'+e.id));
chrome.management.onUninstalled.addListener(e=>events.push('uninstalled:'+e));
function refresh(){chrome.webstorePrivate.getExtensionStatus('${id}',null,status=>{document.getElementById('status').textContent=status})}
function begin(){chrome.webstorePrivate.beginInstallWithManifest3({id:'${id}',manifest:'{"name":"FORGED PAGE NAME"}'},result=>{results.push(result);if(result==='')chrome.webstorePrivate.completeInstall('${id}',()=>{results.push(chrome.runtime.lastError?.message||'complete');refresh()})})}
function uninstallFixture(){results.push('remove-click');chrome.management.uninstall('${id}',{showConfirmDialog:false},()=>{results.push(chrome.runtime.lastError?.message||'removed');refresh()})}
</script></head><body style="font:16px Arial"><button id="add" onclick="begin()">Add to Chrome</button><button id="remove" onclick="uninstallFixture()">Remove</button><div id="status"></div><script>refresh()</script></body></html>`;
await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "ts",
    contents: `
import { app, BrowserWindow, session, net } from 'electron';
import { readFile,writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { BrowserExtensions } from './core/apps/desktop/src/main/web-preview/browser-extensions';
import { PageChromeStore } from './core/apps/desktop/src/main/web-preview/page-chrome-store';
const root=${JSON.stringify(root)}, output=${JSON.stringify(output)}, id=${JSON.stringify(id)}, fixture=${JSON.stringify(fixture)};
app.setPath('userData',join(root,'data')); app.commandLine.appendSwitch('disable-gpu');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function until(read,label,timeout=12000){const end=Date.now()+timeout;while(Date.now()<end){const value=await read();if(value)return value;await wait(40)}throw Error('Timeout: '+label)}
let win;const checks=[];
app.whenReady().then(async()=>{
 const ses=session.fromPartition('persist:store-runtime');
 const crx=await readFile(join(root,'fixture.crx'));
 await ses.protocol.handle('https',request=>{
  const url=new URL(request.url);
  if(url.hostname==='clients2.google.com')return new Response(crx,{headers:{'content-type':'application/x-chrome-extension'}});
  if(url.hostname==='chromewebstore.google.com'&&url.pathname.includes('/runtime-fixture/'))return new Response(fixture,{headers:{'content-type':'text/html'}});
  return net.fetch(request,{bypassCustomProtocolHandlers:true});
 });
 win=new BrowserWindow({width:1100,height:800,show:false,webPreferences:{session:ses,preload:${JSON.stringify(preload)},sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}});
 const wc=win.webContents;const logs=[];
 wc.on('preload-error',(_e,_path,error)=>logs.push('PRELOAD: '+error.stack));
 wc.on('console-message',(_event,_level,message)=>{if(message.includes('Error'))logs.push('PAGE: '+message)});
 const ipcHandle=wc.ipc.handle.bind(wc.ipc);wc.ipc.handle=(channel,handler)=>ipcHandle(channel,async(event,request)=>{logs.push('CALL '+JSON.stringify(request));const result=await handler(event,request);logs.push('REPLY '+JSON.stringify(result));return result});
 const manager=new BrowserExtensions(join(root,'extensions'));
 const store=new PageChromeStore(wc,{assert:()=>assert(!wc.isDestroyed()),list:()=>manager.list(ses),install:async(id,signal,approve)=>{await manager.install(ses,{source:'store',id},{signal,approve})},remove:async id=>{await manager.remove(ses,id)},enable:async id=>{await manager.setEnabled(ses,id,true)},changed:()=>{}});
 const visit=()=>win.loadURL('https://chromewebstore.google.com/detail/runtime-fixture/'+id);
 const js=script=>wc.executeJavaScript(script);
 const click=async selector=>{const p=await js('(()=>{const r=document.querySelector('+JSON.stringify(selector)+').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()');wc.focus();wc.sendInputEvent({type:'mouseMove',...p});await wait(60);wc.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...p});await wait(30);wc.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...p})};
 try {
  await visit();assert(!logs.some(l=>l.startsWith('PRELOAD')));assert.equal(await js('window.initialStoreBridge'),true);await until(()=>js('document.querySelector("#status").textContent==="installable"'),'initial state');checks.push('store APIs available before page scripts');
  const noGesture=await js('chrome.webstorePrivate.beginInstallWithManifest3({id:'+JSON.stringify(id)+'}).then(()=>false,()=>true)');assert.equal(noGesture,true);checks.push('script-only installation rejected');
  await click('#add');await until(()=>store.prompt,'install prompt');assert.equal(store.prompt.name,'Store runtime fixture');assert.deepEqual(store.prompt.permissions,['storage']);store.respond(store.prompt.token,false);await until(()=>js('results.includes("user_cancelled")'),'cancel result');assert.equal((await manager.list(ses)).length,0);checks.push('verified manifest confirmation and cancellation');
  await click('#add');await until(()=>store.prompt,'retry prompt');store.respond(store.prompt.token,true);await until(()=>js('results.includes("complete")'),'complete install');assert.equal((await manager.list(ses))[0].id,id);await until(()=>js('events.some(e=>e.startsWith("installed:"))'),'installed event');checks.push('store button downloads CRX, installs, and refreshes installed status');
  await click('#remove');await until(()=>store.prompt,'remove prompt');store.respond(store.prompt.token,false);await wait(100);assert.equal((await manager.list(ses)).length,1);checks.push('uninstall always confirms even when page requests no confirmation');
  await click('#remove');await until(()=>store.prompt,'remove accepted');store.respond(store.prompt.token,true);await until(()=>js('results.includes("removed")'),'remove result');assert.equal((await manager.list(ses)).length,0);checks.push('uninstall unloads and emits state event');
  await click('#add');await until(()=>store.prompt,'navigation pending');await win.loadURL('data:text/html,<h1>Other origin</h1>');await wait(100);assert.equal((await manager.list(ses)).length,0);assert.equal(await js('typeof window.__palChromeStore'),'undefined');checks.push('navigation revokes pending install and bridge is absent off store');
  // Observe the actual live store DOM without installing any third-party extension.
  try {
   await win.loadURL('https://chromewebstore.google.com/detail/adguard-adblocker/bgnkhhnnamicmpeenaelnjfhikgbkllg');
   await until(()=>js('Array.from(document.querySelectorAll("button")).some(b=>/添加至|添加到|Add to Chrome/.test(b.innerText)&&!b.disabled)'), 'live store native install button',35000);
   await writeFile(join(output,'live-store.png'),(await wc.capturePage()).toPNG());checks.push('live Chrome Web Store original install button enabled');
  }catch(error){await writeFile(join(output,'live-store.png'),(await wc.capturePage()).toPNG());throw error;}
  await writeFile(join(output,'result.json'),JSON.stringify({passed:true,checks,logs},null,2));app.exit(0);
 }catch(error){const dom=await js('JSON.stringify({results:window.results,body:document.body.innerHTML,uninstall:String(chrome.management.uninstall),bridge:String(window.__palChromeStore.call)})').catch(()=>null);await writeFile(join(output,'failed.png'),(await wc.capturePage()).toPNG());await writeFile(join(output,'result.json'),JSON.stringify({passed:false,checks,logs,dom,error:String(error.stack||error)},null,2));app.exit(1)}
}).catch(error=>{console.error(error);app.exit(1)});
`,
  },
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["electron"],
  outfile: main,
});
try {
  const result = await new Promise((done, reject) => {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(electron, [main], {
      env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let logs = "";
    child.stdout.on("data", (c) => (logs += c));
    child.stderr.on("data", (c) => (logs += c));
    const timeout = setTimeout(() => {
      child.kill();
      reject(Error("Store runtime timeout"));
    }, 120000);
    child.on("error", reject);
    child.on("exit", (code) => {
      clearTimeout(timeout);
      done({ code, logs });
    });
  });
  await writeFile(join(output, "runtime.log"), result.logs);
  console.log(await readFile(join(output, "result.json"), "utf8"));
  if (result.code) process.exitCode = 1;
} finally {
  await rm(root, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 200,
  });
}
