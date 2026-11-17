import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";

// Exercise the real welcome, catalog hook, SDK clients, draft owner and shared
// InlineChoice. Only native service replies and unused contribution positions
// are doubled. Catalog requests stay pending until explicitly answered.
const root = fileURLToPath(new URL("../../../", import.meta.url));
const plugin = join(root, "plugins/conversation-views");
const sdk = join(root, "packages/plugin-sdk/src");
const ui = join(root, "packages/ui/src");
const sourceRef = process.argv
  .find((arg) => arg.startsWith("--source-ref="))
  ?.slice(13);
const artifacts = join(
  root,
  "apps/desktop/artifacts",
  `welcome-refresh-browser-${Date.now()}`,
);
mkdirSync(artifacts, { recursive: true });
const source = `
import React,{useState} from "react";
import {createRoot} from "react-dom/client";
import i18next from "i18next";
import {I18nextProvider} from "react-i18next";
import {ApplicationPlatformProvider} from "@yomni/plugin-sdk/application-react-context";
import {publishComposerDraftController} from "@yomni/plugin-sdk/composer-ui";
import {createComposerDraftStore} from "../composer/ui/app/composer-draft-store.ts";
import {FixtureContext} from "@yomni/ui-runtime";
import {UiProvider} from "../../packages/ui/src/provider.tsx";
import {ConversationWelcome} from "./ui/features/chat/ConversationWelcome.tsx";
import "../../packages/ui/src/styles.css";
import "../../packages/ui/src/tokens.css";
import "../../packages/ui/src/settings-codex.css";
import "../../packages/ui/src/chat.css";
import "../../packages/ui/src/menu.css";

await i18next.init({lng:"en",fallbackLng:"en",resources:{en:{core:{}}}});
for(const account of ["one","two"]){
  const drafts=createComposerDraftStore(account);
  drafts.retain();
  publishComposerDraftController(account,drafts);
}
const channels=new Map();
const requests=[];
let sequence=0;
function deliver(channel,value,error){
  if(channel.waiting){const {resolve,reject}=channel.waiting;channel.waiting=undefined;error?reject(error):resolve(value);}
  else channel.queue.push({value,error});
}
function register(request){
  const channel={id:String(++sequence),request,queue:[],closed:false};
  channels.set(channel.id,channel);
  if(request.kind==="call")requests.push({channel,scope:request.scope??{},settled:false});
  return channel;
}
const platform={services:{
  call(alias,method,input,options){
    if(alias!=="executors"||method!=="list")throw new Error("Unexpected call: "+alias+"."+method);
    // The old welcome calls without a signal. Keep the comparison on the same
    // real public client while supporting both its call and iterator transports.
    const channel=register({alias,method,input,...options,kind:"call"});
    return new Promise((resolve,reject)=>{channel.waiting={resolve:value=>resolve(value.value),reject};});
  },
  async open(request){
    if(request.alias!=="executors"||!((request.kind==="subscription"&&request.method==="changed")||(request.kind==="call"&&request.method==="list")))
      throw new Error("Unexpected channel: "+request.alias+"."+request.method);
    return {id:register(request).id};
  },
  next(id){
    const channel=channels.get(id);
    if(channel.closed)return Promise.resolve({done:true});
    if(channel.queue.length){const {value,error}=channel.queue.shift();return error?Promise.reject(error):Promise.resolve(value);}
    return new Promise((resolve,reject)=>{channel.waiting={resolve,reject};});
  },
  async close(id){const channel=channels.get(id);if(channel&&!channel.closed){channel.closed=true;deliver(channel,{done:true});}}
}};
function catalog({defaultName="Yomni",agentName="Research assistant"}={}){
  return {items:[
    {id:"default",name:defaultName,kind:"default",reference:{source:"yomni.default-agent.source",id:"default"}},
    {id:"research",name:agentName,kind:"agent",reference:{source:"yomni.agents.source",id:"research"}},
  ],managers:[],unavailable:[]};
}
window.requests=()=>requests.map(({channel,scope,settled})=>({id:channel.id,scope,settled,closed:channel.closed}));
window.reply=(id,value={},success=true)=>{
  const request=requests.find(request=>request.channel.id===id);
  if(!request)throw new Error("Unknown request: "+id);
  request.settled=true;
  deliver(request.channel,{done:false,value:catalog(value)},success?undefined:new Error("Expected catalog failure"));
};
window.replyAll=value=>{for(const request of requests)if(!request.settled&&!request.channel.closed)window.reply(request.channel.id,value);};
window.executorChanged=()=>{
  for(const channel of channels.values())if(!channel.closed&&channel.request.kind==="subscription")
    deliver(channel,{done:false,value:{revision:Date.now()}});
};
function App(){
  const [scope,setScope]=useState({accountKey:"one",projectId:"default",sessionId:undefined});
  const [revisions,setRevisions]=useState({});
  window.scope=next=>setScope(current=>({...current,...next}));
  window.globalChanged=owner=>setRevisions(current=>({...current,[owner]:(current[owner]??0)+1}));
  return <FixtureContext.Provider value={{accountKey:scope.accountKey,revisions}}>
    <ConversationWelcome icon={<span aria-hidden>◌</span>} title="Start working"
      projectSelector={()=> <span>Default project</span>} projectId={scope.projectId}
      sessionId={scope.sessionId} draftGeneration={0}/>
  </FixtureContext.Provider>;
}
const theme=new URLSearchParams(location.search).get("theme")==="dark"?"dark":"light";
createRoot(document.getElementById("root")).render(<React.StrictMode><I18nextProvider i18n={i18next}>
  <ApplicationPlatformProvider platform={platform}><UiProvider theme={theme} locale="en" density="compact" className="yomni-settings-codex"
    style={{padding:16,minHeight:"100vh",background:"var(--yomni-page)",display:"grid",placeItems:"center"}}><App/></UiProvider></ApplicationPlatformProvider>
</I18nextProvider></React.StrictMode>);
`;
const fixture = await build({
  stdin: {
    contents: source,
    resolveDir: plugin,
    sourcefile: "welcome-refresh.tsx",
    loader: "tsx",
  },
  bundle: true,
  write: false,
  outdir: "welcome-refresh-fixture",
  platform: "browser",
  format: "esm",
  target: "es2022",
  jsx: "automatic",
  alias: {
    "@yomni/ui/conversation-welcome": join(ui, "conversation-welcome.tsx"),
    "@yomni/ui/icons": join(ui, "icons.tsx"),
    "@yomni/plugin-sdk/application-react-context": join(
      sdk,
      "application-react-context.tsx",
    ),
    "@yomni/plugin-sdk/application-clients": join(
      sdk,
      "application-clients.ts",
    ),
    "@yomni/plugin-sdk/composer-ui": join(sdk, "composer-ui.ts"),
  },
  plugins: [
    {
      name: "unused-welcome-contributions",
      setup(build) {
        build.onResolve({ filter: /^@yomni\/ui-runtime$/ }, () => ({
          path: "runtime",
          namespace: "fixture",
        }));
        build.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
          loader: "tsx",
          resolveDir: plugin,
          contents:
            'import React from "react";const empty=[];const panels={open(){}};export const FixtureContext=React.createContext({accountKey:"one",revisions:{}});export const usePluginUi=()=>React.useContext(FixtureContext);export const useUiPosition=()=>empty;export const usePanels=()=>panels;export const usePluginView=()=>({});export const PluginView=()=>null;',
        }));
        build.onLoad(
          { filter: /[\\/]ui[\\/]src[\\/]styles\.css$/ },
          ({ path }) => ({
            contents: readFileSync(path, "utf8").replace(
              /^@import[^;]+;\s*/gm,
              "",
            ),
            resolveDir: dirname(path),
            loader: "css",
          }),
        );
        if (sourceRef)
          build.onLoad(
            {
              filter:
                /[\\/]conversation-views[\\/]ui[\\/]features[\\/]chat[\\/]ConversationWelcome\.tsx$/,
            },
            ({ path }) => ({
              // The pre-fix welcome has no catalog hook, so only replace that owning
              // component; an absent old hook does not prevent the red comparison.
              contents: execFileSync(
                "git",
                [
                  "show",
                  `${sourceRef}:${relative(root, path).replaceAll("\\", "/")}`,
                ],
                { cwd: root, encoding: "utf8", windowsHide: true },
              ),
              resolveDir: dirname(path),
              loader: "tsx",
            }),
          );
      },
    },
  ],
  loader: {
    ".svg": "dataurl",
    ".png": "dataurl",
    ".webp": "dataurl",
    ".woff": "dataurl",
    ".woff2": "dataurl",
    ".ttf": "dataurl",
  },
  logLevel: "warning",
});
const javascript = fixture.outputFiles.find((file) =>
  file.path.endsWith(".js"),
);
const css = fixture.outputFiles.find((file) => file.path.endsWith(".css"));
const server = createServer((request, response) => {
  const asset =
    request.url === "/fixture.js"
      ? javascript
      : request.url === "/fixture.css"
        ? css
        : undefined;
  response.setHeader(
    "Content-Type",
    request.url === "/fixture.js"
      ? "text/javascript"
      : request.url === "/fixture.css"
        ? "text/css"
        : "text/html",
  );
  response.end(
    asset?.contents ??
      '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><body style="margin:0"><div id="root"></div><script type="module" src="/fixture.js"></script>',
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let browser;
const results = [];
try {
  browser = await chromium.launch({
    headless: true,
    ...(existsSync(
      "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    )
      ? { channel: "msedge" }
      : {}),
  });
  for (const theme of ["light", "dark"]) {
    const page = await browser.newPage({
      viewport: { width: 950, height: 760 },
    });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(
      `http://127.0.0.1:${server.address().port}/?theme=${theme}`,
    );
    const trigger = page.getByRole("button", {
      name: "Choose an assistant or team",
      exact: true,
    });
    const pending = () =>
      page.evaluate(() =>
        window
          .requests()
          .filter((request) => !request.settled && !request.closed),
      );
    await expect.poll(async () => (await pending()).length).toBeGreaterThan(0);
    await page.evaluate(() => window.replyAll({}));
    await expect(trigger).toHaveText("Yomni");
    await expect(trigger).toBeEnabled();
    const reads = await page.evaluate(() => window.requests().length);
    await page.waitForTimeout(250);
    const appearance = () =>
      trigger.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return {
          text: element.textContent,
          disabled: element.disabled,
          width: rect.width,
          height: rect.height,
          x: rect.x,
          y: rect.y,
          opacity: getComputedStyle(element).opacity,
        };
      });
    const stable = await appearance();
    await page.evaluate(() => {
      window.globalChanged("yomni.memory");
      window.globalChanged("yomni.channels");
    });
    for (let frame = 0; frame < 16; frame++) {
      await page.evaluate(() => new Promise(requestAnimationFrame));
      assert.deepEqual(
        await appearance(),
        stable,
        `${theme}: unrelated plugin updates keep the name, layout and interaction unchanged`,
      );
    }
    assert.equal(
      await page.evaluate(() => window.requests().length),
      reads,
      `${theme}: unrelated updates do not reread executors`,
    );

    await trigger.click();
    await page
      .getByRole("menuitem", { name: "Research assistant", exact: true })
      .click();
    await expect(trigger).toHaveText("Research assistant");
    await page.evaluate(() => window.executorChanged());
    await expect.poll(async () => (await pending()).length).toBe(1);
    await expect(trigger).toHaveText("Research assistant");
    await expect(trigger).toBeEnabled();
    await trigger.click();
    await expect(
      page.getByRole("menuitem", { name: /^Research assistant/ }),
    ).toBeVisible();
    await page.waitForTimeout(250);
    await page.screenshot({
      path: join(artifacts, `${theme}-pending-menu.png`),
      fullPage: true,
    });
    await page.keyboard.press("Escape");
    await page.evaluate(() =>
      window.replyAll({ defaultName: "Yomni", agentName: "Research revised" }),
    );
    await expect(trigger).toHaveText("Research revised");

    await page.evaluate(() => window.executorChanged());
    await expect.poll(async () => (await pending()).length).toBe(1);
    const failedRequest = (await pending())[0].id;
    await page.evaluate((id) => window.reply(id, {}, false), failedRequest);
    await expect.poll(async () => (await pending()).length).toBe(0);
    await expect(trigger).toHaveText("Research revised");
    await expect(trigger).toBeEnabled();
    await trigger.click();
    await expect(page.getByRole("alert")).toHaveText(
      "Could not load assistants. Retry.",
    );
    await expect(
      page.getByRole("menuitem", { name: /^Research revised/ }),
    ).toBeVisible();
    await page.keyboard.press("Escape");

    await page.evaluate(() => window.executorChanged());
    await expect.poll(async () => (await pending()).length).toBe(1);
    const staleRequest = (await pending())[0].id;
    for (const [scope, name] of [
      [{ projectId: "other-project" }, "Other project"],
      [{ sessionId: "other-session" }, "Other session"],
      [{ accountKey: "two" }, "Other account"],
    ]) {
      await page.evaluate((scope) => window.scope(scope), scope);
      await expect.poll(async () => (await pending()).length).toBe(1);
      await expect(trigger).toHaveText("Yomni");
      await expect(trigger).toBeDisabled();
      assert.ok(
        !(await page.locator(".yomni-welcome-context").innerText()).includes(
          "Research revised",
        ),
      );
      const request = (await pending())[0];
      assert.equal(request.scope.projectId, "other-project");
      if (scope.sessionId)
        assert.equal(request.scope.sessionId, scope.sessionId);
      await page.evaluate(() =>
        window.replyAll({ defaultName: "Scope result" }),
      );
      await expect(trigger).toHaveText("Scope result");
      await expect(trigger).toBeEnabled();
      results.push(`${theme}: ${name} scope isolation`);
    }
    await page.evaluate(
      (id) => window.reply(id, { defaultName: "Stale result" }),
      staleRequest,
    );
    await expect(trigger).toHaveText("Scope result");
    await page.setViewportSize({ width: 390, height: 650 });
    await trigger.click();
    await expect(
      page.getByRole("menuitem", { name: /^Scope result/ }),
    ).toBeVisible();
    await page.waitForTimeout(250);
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      `${theme}: narrow window fits without horizontal overflow`,
    );
    await page.screenshot({
      path: join(artifacts, `${theme}-narrow-menu.png`),
      fullPage: true,
    });
    await page.keyboard.press("Escape");
    assert.deepEqual(errors, [], `${theme}: no browser runtime errors`);
    await page.close();
    results.push(
      `${theme}: no global rereads or flicker, related refresh/rename/failure, usable pending menus and narrow layout`,
    );
    console.log(results.at(-1));
  }
  writeFileSync(
    join(artifacts, "result.json"),
    JSON.stringify({ passed: true, results }, null, 2),
  );
  console.log(`Screenshots and results: ${artifacts}`);
} catch (error) {
  writeFileSync(
    join(artifacts, "result.json"),
    JSON.stringify({ passed: false, results, error: String(error) }, null, 2),
  );
  throw error;
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
