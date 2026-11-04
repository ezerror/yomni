import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { build } from "esbuild";
const plugin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repo = path.resolve(plugin, "../.."),
  require = createRequire(path.join(repo, "package.json"));
const { chromium } = require("playwright");
const artifacts = path.join(
  repo,
  "apps/desktop/artifacts/desktop",
  `notification-presenter-scope-${Date.now()}`,
);
await fs.mkdir(artifacts, { recursive: true });
const absolute = (file) => path.join(repo, file).replaceAll("\\", "/");
const adapters = {
  name: "notification-scope-fixture",
  setup(builder) {
    builder.onResolve(
      {
        filter:
          /^@anypal\/plugin-sdk\/(application-clients|application-react-context)$/,
      },
      (args) => ({ path: args.path, namespace: "scope-fixture" }),
    );
    builder.onLoad({ filter: /.*/, namespace: "scope-fixture" }, (args) => ({
      loader: "ts",
      resolveDir: repo,
      contents: args.path.endsWith("application-clients")
        ? `import {useContext} from 'react';export const useApplicationServices=()=>({notifications:useContext(globalThis.__scopeContext).client});export {observeServiceEvents} from ${JSON.stringify(absolute("packages/plugin-sdk/src/application-clients.ts"))};`
        : `import {useContext} from 'react';export const useApplicationPlatform=()=>useContext(globalThis.__scopeContext).platform;`,
    }));
    builder.onResolve({ filter: /^react-i18next$/ }, () => ({
      path: "i18n",
      namespace: "scope-fixture-extra",
    }));
    builder.onResolve({ filter: /^@anypal\/ui-runtime\/theme$/ }, () => ({
      path: "theme",
      namespace: "scope-fixture-extra",
    }));
    builder.onLoad(
      { filter: /.*/, namespace: "scope-fixture-extra" },
      (args) => ({
        loader: "js",
        resolveDir: repo,
        contents:
          args.path === "i18n"
            ? `const i18n={language:'en',on(){},off(){}};export const useTranslation=()=>({i18n});`
            : `export const readThemePreferences=()=>({mode:'light',accent:'#777'});export const resolvedThemeMode=()=> 'light';export const themeAccent=()=> '#777';export const THEME_CHANGE_EVENT='test-theme';export const THEME_PACK_CHANGE_EVENT='test-theme-pack';`,
      }),
    );
  },
};
await build({
  stdin: {
    loader: "tsx",
    resolveDir: repo,
    contents: `
import React,{act,createContext} from 'react';
import {createRoot} from 'react-dom/client';
import {NotificationPresenter} from ${JSON.stringify(absolute("plugins/notifications/ui/NotificationPresenter.tsx"))};
import {NotificationsClient} from ${JSON.stringify(absolute("packages/plugin-sdk/src/notifications.ts"))};
import {RemoteHostError} from '@anypal/contracts';
globalThis.IS_REACT_ACT_ENVIRONMENT=true;
const Context=globalThis.__scopeContext=createContext(undefined);
const check=(condition,message)=>{if(!condition)throw new Error(message);};
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
const unavailable=()=>new RemoteHostError('UNAVAILABLE','fixture','Real provider failure',true);
function fixture(){
 let rejectOverlay,resolveOverlay;
 const overlay=new Promise((resolve,reject)=>{rejectOverlay=reject;resolveOverlay=resolve;});
 const windowListeners=new Set(),calls=[],streams=new Map();
 const state={calls,windowListeners,streams,rejectOverlay,resolveOverlay,contextFailure:undefined};
 const handle={apiVersion:1,call(method,input,scope){calls.push({method,input,signal:scope?.signal});if(method==='overlay')return overlay;if(method==='context'&&state.contextFailure)return Promise.reject(state.contextFailure);return Promise.resolve();},subscribe(event,scope){
   let pending,done=false;
   const close=()=>{done=true;pending?.resolve({done:true});pending=undefined;scope?.signal?.removeEventListener('abort',abort);};
   const abort=()=>{done=true;pending?.reject(scope.signal.reason);pending=undefined;};
   const iterator={ [Symbol.asyncIterator](){return this;},next(){if(done)return Promise.resolve({done:true});return new Promise((resolve,reject)=>{pending={resolve,reject};});},async return(){close();return {done:true};},fail(error){pending?.reject(error);pending=undefined;} };
   scope?.signal?.addEventListener('abort',abort,{once:true});streams.set(event,iterator);return iterator;
 }};
 const client=new NotificationsClient({query:handle,management:handle});
 const platform={window:{state:async()=>({focused:true,visible:true}),onChanged(callback){windowListeners.add(callback);return()=>windowListeners.delete(callback);}},overlays:{open:async()=>({id:'overlay'}),close:async()=>{},layout:async()=>{},setInput:async()=>{},onClosed:()=>()=>{},onOutsidePointer:()=>()=>{}}};
 return Object.assign(state,{client,platform});
}
async function mounted(state){const element=document.createElement('div');document.body.append(element);const root=createRoot(element),lease=new AbortController();await act(async()=>{root.render(<Context.Provider value={state}><NotificationPresenter clientId="fixture" api={{signal:lease.signal}}/></Context.Provider>);await tick();});return{lease,async close(){await act(async()=>{root.unmount();await tick();});element.remove();}};}
globalThis.runNotificationChecks=async()=>{
 const originalWarn=console.warn,warnings=[];console.warn=(...args)=>warnings.push(args);
 const rows=[];
 try{
  {
   const state=fixture(),view=await mounted(state);const read=state.calls.find(call=>call.method==='overlay');check(read?.signal&&!read.signal.aborted,'Overlay has no live effect scope');
   await view.close();check(read.signal.aborted,'View scope did not abort');check(state.calls.filter(call=>call.method==='releaseContext').length===1,'Normal unmount skipped releaseContext');check(!state.calls.find(call=>call.method==='releaseContext').signal,'Cleanup incorrectly used aborted effect scope');
   await act(async()=>{state.rejectOverlay(unavailable());await tick();});check(warnings.length===0,'Late unmounted overlay result logged failure');rows.push('late-overlay-and-owner-cleanup');
  }
  {
   const state=fixture(),view=await mounted(state);state.resolveOverlay({clientId:'fixture',visible:false,mode:'preview',banners:[],queued:0});await act(tick);
   await act(async()=>{state.streams.get('presentation').fail(new RemoteHostError('CANCELLED','plugin-service','Owner stopped',false));await tick();});
   const before=state.calls.filter(call=>call.method==='context').length;
   await act(async()=>{for(const callback of state.windowListeners)callback({focused:false,visible:false});await tick();});
   check(state.calls.filter(call=>call.method==='context').length===before,'Window state wrote after provider stopped');check(warnings.length===0,'Cancellation logged failure');await view.close();check(!state.calls.some(call=>call.method==='releaseContext'),'Stopped provider received cleanup write');rows.push('source-cancel-stops-window-writes');
  }
  for(const operation of ['overlay','context']){
   const state=fixture(),failure=unavailable();if(operation==='context')state.contextFailure=failure;const before=warnings.length,view=await mounted(state);
   await act(async()=>{if(operation==='overlay')state.rejectOverlay(failure);else state.resolveOverlay({clientId:'fixture',visible:false,mode:'preview',banners:[],queued:0});await tick();});
   check(warnings.slice(before).some(args=>args.includes(failure)),'Active '+operation+' UNAVAILABLE was hidden');await view.close();rows.push('active-'+operation+'-failure-observable');
  }
  return{rows,passed:true};
 }finally{console.warn=originalWarn;}
};
`,
  },
  outfile: path.join(artifacts, "fixture.js"),
  bundle: true,
  format: "iife",
  platform: "browser",
  plugins: [adapters],
  define: { "process.env.NODE_ENV": '"development"' },
  logLevel: "silent",
});
const html = path.join(artifacts, "index.html");
await fs.writeFile(
  html,
  '<!doctype html><meta charset=utf-8><script src="fixture.js"></script>',
);
let browser;
const result = { artifacts, passed: false, errors: [] };
try {
  browser = await chromium.launch({
    headless: true,
    ...(process.env.NOTIFICATION_BROWSER_CHANNEL
      ? { channel: process.env.NOTIFICATION_BROWSER_CHANNEL }
      : {}),
  });
  const page = await browser.newPage();
  page.on("pageerror", (error) =>
    result.errors.push({ message: error.message, stack: error.stack }),
  );
  await page.goto("file:///" + html.replaceAll("\\", "/"));
  result.checks = await page.evaluate(() => globalThis.runNotificationChecks());
  assert.equal(result.errors.length, 0);
  result.passed = result.checks.passed;
} catch (error) {
  result.failure = { message: error.message, stack: error.stack };
  process.exitCode = 1;
} finally {
  await browser?.close();
  await fs.writeFile(
    path.join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  console.log(JSON.stringify(result));
}
