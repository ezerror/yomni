import assert from "node:assert/strict";
import { _electron as electron } from "@playwright/test";
import { build } from "esbuild";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";

// This isolated runner builds only its own Electron fixture, not the product.
const artifacts = resolve(
  "artifacts/desktop",
  `frontend-services-${Date.now()}`,
);
await mkdir(join(artifacts, "profile"), { recursive: true });
const main = join(artifacts, "main.cjs");
const preload = join(artifacts, "preload.cjs");
const renderer = join(artifacts, "renderer.js");
const options = { bundle: true, logLevel: "silent", target: "es2022" };
await build({
  ...options,
  platform: "node",
  format: "cjs",
  packages: "external",
  outfile: main,
  stdin: {
    resolveDir: process.cwd(),
    sourcefile: "frontend-services-main.ts",
    loader: "ts",
    contents: `
import { app, BrowserWindow, ipcMain } from "electron";
import { FrontendServiceBroker, PluginRuntime } from "../../packages/plugin-host/src/index.ts";
import { registerSurfaces } from "./src/main/plugin-surfaces/register-surfaces.ts";
void (async()=>{
app.setPath("userData", process.env.YOMNI_FRONTEND_PROFILE);
await app.whenReady();
const events = new Set();
let pulls=0, returned=0, waitingReturn=0, epoch=0;
const runtime = new PluginRuntime([], () => true, async id => id);
const provider = { id:"example.native-data", name:"Data", apiVersion:1,version:"1.0.0",main:"data.js",permissions:[],declarations:{},
  provides:{"example.native-data.api":{contract:"example.native.data",apiVersion:1},"example.native-data.ref":{contract:"example.native.reference",apiVersion:1,transport:"reference"}} };
runtime.add({manifest:provider,load:async()=>({activate:async()=>({services:{
  "example.native-data.api":{contract:"example.native.data",apiVersion:1,methods:{
    snapshot:{call:async()=>{for(const emit of events) emit({revision:1}); return {revision:1}}},
    echo:{call:async input=>input},
    sequence:{call:async()=>undefined,stream:()=>({[Symbol.asyncIterator](){return this},next:async()=>({done:false,value:++pulls}),return:async()=>{returned++;return{done:true}}})},
    waiting:{call:async()=>undefined,stream:()=>({[Symbol.asyncIterator](){return this},next:()=>new Promise(()=>{}),return:async()=>{waitingReturn++;return{done:true}}})}
  },events:{changed:{subscribe:emit=>{events.add(emit);return()=>events.delete(emit)}}}},
  "example.native-data.ref":{contract:"example.native.reference",apiVersion:1,transport:"reference",methods:{secret:{call:async()=>({symbol:Symbol()})}}}
}})})});
const consumer={id:"example.native-page",name:"Page",apiVersion:1,version:"1.0.0",main:"page.js",permissions:[],declarations:{},consumes:{
  data:{contract:"example.native.data",apiVersion:1,autoBind:true},reference:{contract:"example.native.reference",apiVersion:1,transport:"reference",autoBind:true}
}};
runtime.add({manifest:consumer,load:async()=>({activate:async()=>{}})});
await runtime.reconcile(new Set([provider.id,consumer.id]));
if(!runtime.available(consumer.id)) throw new Error(JSON.stringify(runtime.list().map(p=>p.error)));
const window=new BrowserWindow({width:800,height:500,show:true,webPreferences:{preload:process.env.YOMNI_FRONTEND_PRELOAD,contextIsolation:true,nodeIntegration:false,sandbox:true}});
const broker=new FrontendServiceBroker(), page=new AbortController(), key={};
window.webContents.once("destroyed",()=>{page.abort(new Error("Page closed"));broker.revoke(key)});
const source=(sender,currentEpoch)=>{
  if(sender!==window.webContents || currentEpoch!==epoch) throw new Error("Page binding expired");
  return {key,signal:AbortSignal.any([page.signal,runtime.lifetime(consumer.id).signal]),scope:{projectId:"bound-project",sessionId:"bound-session"},
    handle:alias=>{const requirement=consumer.consumes[alias];if(!requirement||requirement.transport==="reference")throw new Error("Frontend data service required");return runtime.serviceHandle(consumer.id,alias,"bound-project")}};
};
registerSurfaces({registerHostCommands(){},assertGuestActive:sender=>{if(sender!==window.webContents)throw new Error("Unknown page");page.signal.throwIfAborted()},
  serviceCall:(sender,value,currentEpoch)=>broker.call(source(sender,currentEpoch),value),
  serviceOpen:(sender,value,currentEpoch)=>broker.open(source(sender,currentEpoch),value),
  serviceNext:(sender,id,currentEpoch)=>broker.next(source(sender,currentEpoch),id),
  serviceClose:(sender,id,currentEpoch)=>broker.close(source(sender,currentEpoch),id),
});
const stats=()=>({pulls,returned,waitingReturn,subscribers:events.size,epoch});
globalThis.frontendServiceStats=stats;
ipcMain.handle("fixture:stats",()=>stats());
ipcMain.handle("fixture:switch",()=>{broker.revoke(key);epoch++;window.webContents.send("fixture:epoch",epoch);return epoch});
ipcMain.handle("fixture:disable",async()=>{await runtime.reconcile(new Set());return stats()});
ipcMain.handle("fixture:enable",async()=>{await runtime.reconcile(new Set([provider.id,consumer.id]));return stats()});
app.on("window-all-closed",()=>{});
await window.loadURL("data:text/html;charset=utf-8,"+encodeURIComponent("<!doctype html><title>Frontend service transport</title><body style='font:16px system-ui;padding:32px'><h1>Frontend service transport</h1><p id='status'>Checking isolated service channels…</p></body>"));
app.on("before-quit",()=>{page.abort();broker.revoke(key);void runtime.close()});
})().catch(error=>{console.error(error);app.exit(1)});
`,
  },
});
await build({
  ...options,
  platform: "browser",
  format: "cjs",
  external: ["electron"],
  outfile: preload,
  stdin: {
    resolveDir: process.cwd(),
    sourcefile: "frontend-services-preload.ts",
    loader: "ts",
    contents: `
import {contextBridge,ipcRenderer} from "electron";
import {createFrontendServiceTransport} from "../../packages/plugin-sdk/src/frontend-services.ts";
let epoch=0;
ipcRenderer.on("fixture:epoch",(_event,value)=>{epoch=value});
contextBridge.exposeInMainWorld("yomniPlugin",{services:createFrontendServiceTransport((operation,input)=>ipcRenderer.invoke("yomni.service."+operation,{...input,epoch}))});
contextBridge.exposeInMainWorld("fixture",{stats:()=>ipcRenderer.invoke("fixture:stats"),switch:()=>ipcRenderer.invoke("fixture:switch"),disable:()=>ipcRenderer.invoke("fixture:disable"),enable:()=>ipcRenderer.invoke("fixture:enable"),epoch:()=>epoch});
`,
  },
});
await build({
  ...options,
  platform: "browser",
  format: "iife",
  outfile: renderer,
  stdin: {
    resolveDir: process.cwd(),
    sourcefile: "frontend-services-renderer.ts",
    loader: "ts",
    contents: `
import {createFrontendServiceHandle} from "../../packages/plugin-sdk/src/frontend-services.ts";
globalThis.createServiceHandle=createFrontendServiceHandle;
`,
  },
});
let app;
const errors = [],
  stderr = [];
try {
  const env = {
    ...process.env,
    YOMNI_FRONTEND_PROFILE: join(artifacts, "profile"),
    YOMNI_FRONTEND_PRELOAD: preload,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ args: [main], env });
  app.process().stderr?.on("data", (chunk) => stderr.push(String(chunk)));
  const page = await app.firstWindow();
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addScriptTag({ path: renderer });
  const subscription = await page.evaluate(async () => {
    const handle = globalThis.createServiceHandle(
      window.yomniPlugin.services,
      "data",
    );
    const events = handle.subscribe("changed");
    const snapshot = await handle.call("snapshot", {});
    const event = await events.next();
    await events.return();
    const large = { body: "Full conversation body ".repeat(30_000) };
    const echoed = await handle.call("echo", large);
    return {
      snapshot,
      event,
      length: echoed.body.length,
      stats: await window.fixture.stats(),
    };
  });
  assert.deepEqual(subscription.snapshot, { revision: 1 });
  assert.deepEqual(subscription.event, { done: false, value: { revision: 1 } });
  assert(subscription.length > 100_000);
  assert.equal(subscription.stats.subscribers, 0);
  const stream = await page.evaluate(async () => {
    const handle = globalThis.createServiceHandle(
      window.yomniPlugin.services,
      "data",
    );
    const stream = handle.stream("sequence", {});
    const before = await window.fixture.stats();
    const first = await stream.next();
    const checkpoint = await window.fixture.stats();
    await stream.return();
    return {
      before,
      first,
      checkpoint,
      after: await window.fixture.stats(),
      done: await stream.next(),
    };
  });
  assert.equal(stream.before.pulls, 0);
  assert.deepEqual(stream.first, { done: false, value: 1 });
  assert.equal(stream.checkpoint.pulls, 1);
  assert.equal(stream.after.pulls, 1);
  assert.equal(stream.after.returned, 1);
  assert.equal(stream.done.done, true);
  const concurrent = await page.evaluate(async () => {
    const transport = window.yomniPlugin.services;
    const channel = await transport.open({
      kind: "stream",
      alias: "data",
      method: "waiting",
    });
    const pending = transport.next(channel.id).then(
      () => "delivered",
      () => "cancelled",
    );
    const second = await transport.next(channel.id).then(
      () => "accepted",
      (error) => error.message,
    );
    await transport.close(channel.id);
    let reference;
    try {
      await transport.call("reference", "secret", {});
    } catch (error) {
      reference = error.message;
    }
    return {
      first: await pending,
      second,
      reference,
      stats: await window.fixture.stats(),
    };
  });
  assert.equal(concurrent.first, "cancelled");
  assert.match(concurrent.second, /one frontend service pull/);
  assert.match(concurrent.reference, /data service required/);
  assert.equal(concurrent.stats.waitingReturn, 1);
  const revoked = await page.evaluate(async () => {
    const handle = globalThis.createServiceHandle(
      window.yomniPlugin.services,
      "data",
    );
    const events = handle.subscribe("changed");
    await handle.call("echo", {}); // Registration barrier.
    const next = events.next().then(
      () => "delivered",
      () => "revoked",
    );
    await window.fixture.switch();
    return { result: await next, stats: await window.fixture.stats() };
  });
  assert.equal(revoked.result, "revoked");
  assert.equal(revoked.stats.subscribers, 0);
  await page.waitForFunction(() => window.fixture.epoch() === 1);
  const disabled = await page.evaluate(async () => {
    const handle = globalThis.createServiceHandle(
      window.yomniPlugin.services,
      "data",
    );
    const events = handle.subscribe("changed");
    await handle.call("echo", {});
    const next = events.next().then(
      () => "delivered",
      () => "revoked",
    );
    const stats = await window.fixture.disable();
    return { result: await next, stats };
  });
  assert.equal(disabled.result, "revoked");
  assert.equal(disabled.stats.subscribers, 0);
  await page.locator("#status").evaluate((element) => {
    element.textContent =
      "Subscriptions, pull streams, return, scope revocation and plugin stop passed.";
  });
  await page.screenshot({ path: join(artifacts, "passed.png") });
  assert.deepEqual(errors, []);
  await page.evaluate(async () => {
    await window.fixture.enable();
    const handle = globalThis.createServiceHandle(
      window.yomniPlugin.services,
      "data",
    );
    globalThis.retainedEvents = handle.subscribe("changed");
    await handle.call("echo", {});
  });
  assert.equal(
    (await page.evaluate(() => window.fixture.stats())).subscribers,
    1,
  );
  await page.close();
  const pageClosed = await app.evaluate(() =>
    globalThis.frontendServiceStats(),
  );
  assert.equal(pageClosed.subscribers, 0);
  const result = {
    subscription,
    stream,
    concurrent,
    revoked,
    disabled,
    pageClosed,
    pageerrors: errors.length,
  };
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  console.log(JSON.stringify({ passed: true, artifacts, pageerrors: 0 }));
} finally {
  await writeFile(join(artifacts, "stderr.log"), stderr.join(""));
  if (app) await app.close();
}
