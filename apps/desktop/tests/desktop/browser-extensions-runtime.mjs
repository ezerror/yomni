import { build } from "esbuild";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import electron from "electron";

const root = await mkdtemp(join(tmpdir(), "yomni-extension-runtime-"));
const artifacts = resolve("artifacts/desktop/browser-extensions-runtime");
await mkdir(artifacts, { recursive: true });
await mkdir(join(root, "fixture"));
await writeFile(
  join(root, "fixture/manifest.json"),
  JSON.stringify({
    manifest_version: 3,
    name: "Yomni runtime fixture",
    version: "1.0.0",
    content_scripts: [{ matches: ["http://127.0.0.1/*"], js: ["content.js"] }],
    action: { default_popup: "popup.html" },
  }),
);
await writeFile(
  join(root, "fixture/content.js"),
  'document.documentElement.dataset.yomniExtension="active";',
);
await writeFile(
  join(root, "fixture/popup.html"),
  '<!doctype html><title>Fixture popup</title><p id="fixture">Extension popup ready</p>',
);
const entry = join(root, "runtime.cjs");
const source = `
import { app, session, BrowserWindow } from "electron";
import { BrowserExtensions } from ${JSON.stringify(resolve("../../plugins/browser/tests/native-extension-owner-fixture.ts"))};
import { extensionPage } from ${JSON.stringify(resolve("src/main/web-preview/browser-extensions.ts"))};
import { createServer } from "node:http";
import { join } from "node:path";
import { writeFile, readFile } from "node:fs/promises";
import assert from "node:assert/strict";
const root = process.argv[2], phase = process.argv[3];
app.setPath("userData", join(root, "user-data"));
app.commandLine.appendSwitch("disable-gpu");
app.whenReady().then(async () => {
 const result = {phase, electron: process.versions.electron, checks: []};
 const server = createServer((_req,res)=>res.end("<!doctype html><title>Fixture</title><p>Runtime probe</p>"));
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
 const ses = session.fromPartition("persist:extension-runtime");
 const manager = new BrowserExtensions(join(root,"extensions"));
 const win = new BrowserWindow({show:false,webPreferences:{session:ses,contextIsolation:true,nodeIntegration:false,sandbox:true}});
 const url = "http://127.0.0.1:"+server.address().port+"/";
 const visit = async expected => {
  await win.loadURL(url);
  for(let i=0;i<30;i++) {
   const actual = await win.webContents.executeJavaScript("document.documentElement.dataset.yomniExtension || null");
   if(actual===expected) return;
   await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal(await win.webContents.executeJavaScript("document.documentElement.dataset.yomniExtension || null"),expected);
 };
 try {
  if(phase==="install") {
   const list = await manager.install(ses,{source:"directory",path:join(root,"fixture")});
   assert.equal(list.length,1); assert.equal(list[0].loaded,true);
   const id=list[0].id; await writeFile(join(root,"extension-id"),id);
   result.checks.push("directory install");
   await visit("active"); result.checks.push("MV3 content script executes");
   const popup=extensionPage(ses,id); assert.ok(popup);
   await win.loadURL(popup);
   assert.equal(await win.webContents.executeJavaScript("document.querySelector('#fixture').textContent"),"Extension popup ready");
   result.checks.push("extension popup resource loads");
   await manager.setEnabled(ses,id,false); await visit(null);
   result.checks.push("disable prevents content script");
   await manager.setEnabled(ses,id,true); await visit("active");
   result.checks.push("re-enable restores content script");
  } else {
   const id=await readFile(join(root,"extension-id"),"utf8");
   await manager.restore(ses);
   assert.equal((await manager.list(ses))[0].id,id);
   await visit("active"); result.checks.push("fresh Electron process restores installed extension");
   await manager.remove(ses,id); assert.deepEqual(await manager.list(ses),[]);
   await visit(null); result.checks.push("remove unloads and removes installed state");
  }
  result.ok=true;
 } catch(error) { result.ok=false; result.error=String(error.stack||error); }
 await writeFile(join(root,phase+".json"),JSON.stringify(result,null,2));
 win.destroy(); server.close(); app.exit(result.ok?0:1);
}).catch(error=>{console.error(error);app.exit(1)});
`;
try {
  await build({
    stdin: { contents: source, resolveDir: process.cwd(), loader: "ts" },
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron"],
    outfile: entry,
  });
  const results = [];
  for (const phase of ["install", "restart"]) {
    const output = await new Promise((resolveRun, reject) => {
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      const child = spawn(electron, [entry, root, phase], {
        env,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let log = "";
      child.stdout.on("data", (chunk) => (log += chunk));
      child.stderr.on("data", (chunk) => (log += chunk));
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error("Electron runtime probe timed out"));
      }, 60000);
      child.once("error", reject);
      child.once("exit", (code) => {
        clearTimeout(timer);
        resolveRun({ code, log });
      });
    });
    await writeFile(join(artifacts, `${phase}.log`), output.log);
    const result = JSON.parse(
      await readFile(join(root, `${phase}.json`), "utf8"),
    );
    results.push(result);
    await writeFile(
      join(artifacts, "result.json"),
      JSON.stringify({ electron: result.electron, results }, null, 2),
    );
    if (output.code !== 0 || !result.ok)
      throw new Error(result.error || `Electron exited ${output.code}`);
  }
  console.log(JSON.stringify(results, null, 2));
} finally {
  await rm(root, { recursive: true, force: true });
}
