import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { build } from "esbuild";
import { _electron as electron } from "@playwright/test";

// A real sandboxed Electron bridge; no Yomni installation, plugin or model needed.
const desktop = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const repo = path.resolve(desktop, "../.."),
  require = createRequire(path.join(repo, "package.json"));
const artifacts = path.join(
  desktop,
  "artifacts/desktop",
  `context-bridge-errors-${Date.now()}`,
);
await fs.mkdir(artifacts, { recursive: true });
const preload = path.join(artifacts, "preload.cjs"),
  renderer = path.join(artifacts, "renderer.js");
const source = (file) => path.join(repo, file).replaceAll("\\", "/");
const contractsSource = {
  name: "current-host-result-contract",
  setup(builder) {
    builder.onResolve({ filter: /^@yomni\/contracts$/ }, () => ({
      path: source("packages/contracts/src/index.ts"),
    }));
  },
};
await build({
  stdin: {
    contents: `
import {contextBridge} from 'electron';
import {RemoteHostError} from '@yomni/contracts';
import {encodeBridgeApi} from ${JSON.stringify(source("apps/desktop/src/preload/bridge-errors.ts"))};
let listener,offCalls=0;
const cancelled=()=>Promise.reject(new RemoteHostError('CANCELLED','plugin-service','Owner stopped',false));
const off=()=>{listener=undefined;offCalls++;};
const mount={snapshot:cancelled,async dispose(){throw new DOMException('Mount disposed','AbortError');}};
const api={
  services:{call:cancelled,next:cancelled},
  ui:{slotCall:cancelled,hostPanelCall:cancelled},
  command:{execute:cancelled},
  async conflict(){throw new RemoteHostError('CONFLICT','fixture','Changed elsewhere',true);},
  async unknown(){throw new Error('Unknown provider failure');},
  async success(){return {ok:false,error:{code:'CANCELLED',source:'business',message:'A successful business value',retryable:false}};},
  async bytes(){return new Uint8Array([0,1,128,255]);},
  async array(){return [1,{ok:false}];},
  onChanged(callback){listener=callback;return off;},
  emit(){listener?.({revision:1});},
  offCalls(){return offCalls;},
  async mount(){return mount;},
  async changed(){return {done:false,value:{revision:1}};},
};
contextBridge.exposeInMainWorld('yomniPlatform',encodeBridgeApi(api));
contextBridge.exposeInMainWorld('yomniPlugin',encodeBridgeApi(api));
`,
    resolveDir: repo,
    loader: "ts",
  },
  outfile: preload,
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["electron"],
  plugins: [contractsSource],
  logLevel: "silent",
});
await build({
  stdin: {
    contents: `
import {applicationPlatform} from ${JSON.stringify(source("packages/plugin-sdk/src/application.ts"))};
import {yomni} from ${JSON.stringify(source("packages/plugin-sdk/src/frontend-yomni.ts"))};
import {bridgeErrorApi} from ${JSON.stringify(source("packages/plugin-sdk/src/bridge-errors.ts"))};
import {observeServiceEvents} from ${JSON.stringify(source("packages/plugin-sdk/src/application-clients.ts"))};
import {RemoteHostError,reviveHostBridgeError} from '@yomni/contracts';
const check=(condition,message)=>{if(!condition)throw new Error(message);};
const failure=async(action,expected)=>{try{await action();throw new Error('Expected rejection');}catch(error){check(error instanceof Error,'Not a renderer Error');check(error instanceof RemoteHostError,'Not a renderer RemoteHostError');for(const [key,value]of Object.entries(expected))check(error[key]===value,'Wrong '+key);return {name:error.name,code:error.code,source:error.source,message:error.message,retryable:error.retryable};}};
globalThis.runBridgeChecks=async()=>{
 const api=applicationPlatform(),rows=[];
 check(api===applicationPlatform(),'Platform identity changed');
 check(api.services===api.services&&api.services.call===api.services.call,'Method identity changed');
 const spread={...api},ui={...api.ui};check(typeof spread.services.next==='function'&&typeof ui.slotCall==='function'&&typeof ui.hostPanelCall==='function','Spread lost capabilities');
 check('services' in api&&Object.keys(api).includes('services'),'Enumeration lost capabilities');
 for(const [name,action]of [['service',()=>spread.services.next('channel')],['slot',()=>ui.slotCall({})],['panel',()=>ui.hostPanelCall('token','services.next',{})],['standalone',()=>yomni.command.execute('fixture',{})]])rows.push({name,error:await failure(action,{code:'CANCELLED',source:'plugin-service',message:'Owner stopped',retryable:false,name:'RemoteHostError'})});
 rows.push({name:'conflict',error:await failure(()=>api.conflict(),{code:'CONFLICT',source:'fixture',message:'Changed elsewhere',retryable:true})});
 const business=await api.success();check(business.ok===false&&business.error.source==='business','Business HostResult was unwrapped');
 const bytes=await api.bytes();check(bytes instanceof Uint8Array&&[...bytes].join(',')==='0,1,128,255','Bytes changed');
 check(JSON.stringify(await api.array())==='[1,{"ok":false}]','Array changed');
 let count=0;const off=api.onChanged(event=>{check(event.revision===1,'Callback data changed');count++;});check(typeof off==='function','off became a Promise');api.emit();check(count===1,'Listener did not run');off();api.emit();check(count===1&&api.offCalls()===1,'off did not unsubscribe');
 const rawOff=globalThis.yomniPlatform.onChanged(()=>{});check(bridgeErrorApi(rawOff)===bridgeErrorApi(rawOff),'Same raw off lost facade identity');rawOff();
 const mount=await api.mount();check(mount.snapshot===mount.snapshot,'Returned API method identity changed');const rawMount=await globalThis.yomniPlatform.mount();check(bridgeErrorApi(rawMount)===bridgeErrorApi(rawMount),'Same raw mount lost facade identity');rows.push({name:'mount',error:await failure(()=>mount.snapshot(),{code:'CANCELLED',name:'RemoteHostError'})});rows.push({name:'mount-dispose',error:await failure(()=>mount.dispose(),{code:'CANCELLED',name:'AbortError'})});
 let unknown;try{await api.unknown();}catch(error){unknown=error;}check(unknown instanceof Error&&unknown.message==='Unknown provider failure','Unknown failure was hidden');
 const warnings=[],warn=console.warn;console.warn=(...args)=>warnings.push(args);
 try{
  const cancelled=observeServiceEvents(()=>({[Symbol.asyncIterator](){return this;},next:()=>api.services.next('channel')}),()=>{});
  await new Promise(resolve=>setTimeout(resolve,0));cancelled();check(warnings.length===0,'Remote cancellation logged failure');
  let pulled=false;const reason=new DOMException('Listener failed','AbortError');
  const stop=observeServiceEvents(()=>({[Symbol.asyncIterator](){return this;},async next(){if(pulled)return {done:true};pulled=true;return await api.changed();}}),()=>{throw reason;});
  await new Promise(resolve=>setTimeout(resolve,0));stop();check(warnings.length===1&&warnings[0][1]===reason,'Listener error was hidden');
 }finally{console.warn=warn;}
 const plain={code:'CANCELLED',source:'business',message:'unmarked',retryable:false};check(reviveHostBridgeError(plain)===plain,'Unmarked rejection guessed as wire error');
 return {rows,successHostResult:true,bytes:true,array:true,spread:true,callbackAndOff:true,dynamicMount:true,unknownFailure:true,remoteCancellationQuiet:true,listenerFailureObserved:true};
};`,
    resolveDir: repo,
    loader: "ts",
  },
  outfile: renderer,
  bundle: true,
  platform: "browser",
  format: "iife",
  plugins: [contractsSource],
  logLevel: "silent",
});
const html = path.join(artifacts, "index.html"),
  bootstrap = path.join(artifacts, "bootstrap.cjs");
await fs.writeFile(
  html,
  '<!doctype html><meta charset="utf-8"><title>Bridge error regression</title><script src="renderer.js"></script>',
);
await fs.writeFile(
  bootstrap,
  `const{app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(path.join(artifacts, "profile"))});app.whenReady().then(()=>{const win=new BrowserWindow({show:false,webPreferences:{preload:${JSON.stringify(preload)},contextIsolation:true,sandbox:true,nodeIntegration:false}});win.loadFile(${JSON.stringify(html)});});app.on('window-all-closed',()=>app.quit());`,
);
let app;
const result = { artifacts, passed: false, errors: [] };
try {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({
    executablePath: require("electron"),
    args: [bootstrap],
    env,
    timeout: 15000,
  });
  result.pid = app.process().pid;
  result.runtime = await app.evaluate(() => process.versions);
  const page = await app.firstWindow();
  page.on("pageerror", (error) =>
    result.errors.push({ message: error.message, stack: error.stack }),
  );
  await page.waitForFunction(
    () => typeof globalThis.runBridgeChecks === "function",
    null,
    { timeout: 8000 },
  );
  result.checks = await page.evaluate(() => globalThis.runBridgeChecks());
  assert.equal(result.errors.length, 0);
  result.passed = true;
} catch (error) {
  result.failure = { message: error.message, stack: error.stack };
  process.exitCode = 1;
} finally {
  if (app) {
    const at = Date.now(),
      exited = once(app.process(), "exit");
    await app.evaluate(({ app }) => app.quit());
    const [code, signal] = await exited;
    result.exit = { code, signal, elapsedMs: Date.now() - at };
  }
  await fs.writeFile(
    path.join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  console.log(
    JSON.stringify({
      artifacts,
      passed: result.passed,
      checks: result.checks,
      failure: result.failure,
      exit: result.exit,
    }),
  );
}
