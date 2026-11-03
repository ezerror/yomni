import assert from "node:assert/strict";
import { build } from "esbuild";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

// Real React lifecycle, public controller/hook and Composer owner; the visual toolbar and
// native service responses are protocol doubles so the test stays local and account-free.
const source = `
import React, {useEffect,useState} from "react";
import {createRoot} from "react-dom/client";
import ComposerView from "./ui/index.tsx";
import {ApplicationPlatformProvider} from "@anypal/plugin-sdk/application-react-context";
import {useComposerDrafts,useComposerDraft,getComposerDraftController,composerDraftKey} from "@anypal/plugin-sdk/composer-ui";
const controllers = new Set();
let previous, previousInput;
const platform = session => ({services:{session}, window:{onDelivery:()=>()=>{}}, testServices:{projects:{snapshot:async()=>({snapshot:{items:[]}}),changes(){}}}});
const platforms = [platform(""),platform("created")];
function App(){
  const [session,setSession]=useState("");
  const drafts=useComposerDrafts("account");
  const draft=useComposerDraft(drafts,"project",session||undefined);
  window.markHandoff=()=>{previous=getComposerDraftController("account");previousInput=draft.setInput;};
  window.lateInput=()=>previousInput("Late old input");
  useEffect(()=>drafts.registerComposerSubmit("project",session,async()=>{}),[drafts,session]);
  useEffect(()=>{ const c=getComposerDraftController("account"); if(c)controllers.add(c); });
  const props={accountKey:"account",projectId:"project",sessionId:session,input:draft.input,onInput:draft.setInput,attachments:[],onAttachments:draft.setAttachments,references:[],onReferences:draft.setReferences,onSkill:draft.setSkill,selection:{},profiles:[],pending:false,running:false,onSend:()=>{
    drafts.moveNewComposerDraft("project","created");
    // This changes the contribution's real context/transport just as session creation does.
    setSession("created");
  }};
  return <><output data-session={session}>{session||"new"}</output><ApplicationPlatformProvider platform={platforms[session?1:0]}><ComposerView {...props}/></ApplicationPlatformProvider></>;
}
const root=createRoot(document.getElementById("root"));
root.render(<React.StrictMode><App/></React.StrictMode>);
window.state=()=>({controllers:[...controllers].map(c=>({aborted:c.signal.aborted})),previousAborted:previous?.signal.aborted,changed:previous!==getComposerDraftController("account"),current:getComposerDraftController("account")?.signal.aborted??null,stored:localStorage.getItem("pal.composer.account:account:"+composerDraftKey("project","created"))});
window.finish=()=>root.unmount();
`;
const sdk = fileURLToPath(new URL("../../../packages/plugin-sdk/src/", import.meta.url));
const fixture = await build({
  stdin: { contents: source, resolveDir: fileURLToPath(new URL("..", import.meta.url)), sourcefile: "composer-lifecycle.tsx", loader: "tsx" },
  bundle: true, write: false, platform: "browser", format: "esm", target: "es2022",
  alias: {
    "@anypal/plugin-sdk/composer-ui": sdk + "composer-ui.ts",
    "@anypal/plugin-sdk/application-react-context": sdk + "application-react-context.tsx",
  },
  plugins: [{name:"local-presentation-ports",setup(build){
    build.onResolve({filter:/^@anypal\/plugin-sdk\/application-clients$/},()=>({path:"clients",namespace:"ports"}));
    build.onResolve({filter:/^@anypal\/ui-runtime$/},()=>({path:"runtime",namespace:"ports"}));
    build.onResolve({filter:/\/features\/chat\/ChatComposer$/},()=>({path:"input",namespace:"ports"}));
    build.onResolve({filter:/\/features\/plugin-ui\/PluginComposerSlot$/},()=>({path:"slots",namespace:"ports"}));
    build.onResolve({filter:/^@anypal\/plugin-sdk\/application-react-context$/},()=>({path:sdk+"application-react-context.tsx"}));
    build.onLoad({filter:/.*/,namespace:"ports"},({path})=>({loader:"tsx",resolveDir:fileURLToPath(new URL("..",import.meta.url)),contents:path==="clients"? 'import {useApplicationPlatform} from "@anypal/plugin-sdk/application-react-context"; export const useApplicationServices=()=>useApplicationPlatform().testServices;export const observeServiceEvents=()=>()=>{};':path==="input"?'import React from "react";export const ChatComposer=p=><input aria-label="Draft" value={p.input} onChange={e=>p.onInput(e.target.value)} onKeyDown={e=>{if(e.key==="Enter")p.onSend()}}/>;':path==="slots"?'export const PluginComposerSlot=()=>null;export const PluginComposerDockSlot=()=>null;':'export const PluginBeforeComposerSlot=()=>null;'}));
  }}], loader:{".css":"empty"},
});
const server=createServer((request,response)=>{
  response.setHeader("Content-Type",request.url==="/fixture.js"?"text/javascript":"text/html");
  response.end(request.url==="/fixture.js"?fixture.outputFiles[0].contents:'<!doctype html><div id="root"></div><script type="module" src="/fixture.js"></script>');
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const browser=await chromium.launch({headless:true,channel:"msedge"});
try {
  const page=await browser.newPage(); page.setDefaultTimeout(4000);
  const errors=[]; page.on("pageerror",error=>{ errors.push(error.message); console.error(error.message); });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByRole("textbox",{name:"Draft"}).fill("Unsent input");
  await page.evaluate(()=>window.markHandoff());
  await page.getByRole("textbox",{name:"Draft"}).press("Enter");
  await page.locator('output[data-session="created"]').waitFor();
  assert.equal(await page.getByRole("textbox",{name:"Draft"}).inputValue(),"Unsent input");
  await page.getByRole("textbox",{name:"Draft"}).fill("Next message");
  await page.evaluate(()=>window.lateInput());
  assert.equal(await page.getByRole("textbox",{name:"Draft"}).inputValue(),"Next message");
  const state=await page.evaluate(()=>window.state());
  assert.equal(state.current,false);
  assert.equal(state.previousAborted,true);
  assert.equal(state.changed,true);
  assert.ok(state.controllers.some(c=>c.aborted),"the previous context was released");
  assert.equal(JSON.parse(state.stored).input,"Next message");
  await page.evaluate(()=>window.finish());
  assert.equal((await page.evaluate(()=>window.state())).current,null);
  assert.deepEqual(errors,[]);
  console.log("Composer mounted StrictMode session handoff passed");
} finally {
  await browser.close(); await new Promise(resolve=>server.close(resolve));
}
