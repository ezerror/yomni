import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";

// Exercise SettingsPage and its production page transition with real React.
// Its visual children are a small test shell; the notification predicate,
// refresh coordinator, captured platform, and service clients remain real.
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const plugin = join(repo, "plugins/settings");
const sdk = join(repo, "packages/plugin-sdk/src");
const artifacts = join(
  repo,
  "apps/desktop/artifacts/desktop",
  `settings-refresh-${Date.now()}`,
);
await mkdir(artifacts, { recursive: true });
const shell = `
  import React from "react";
  export {PageTransition} from "./packages/ui-runtime/src/page-transition";
  export const hostSettingsStyle="";
  export const UiProvider=({children})=><>{children}</>;
  export const SettingsWorkspace=({sidebar,children})=><main>{sidebar}{children}</main>;
  export const SettingsNavigation=({entries,onSelect})=><nav>{entries.map(entry=>
    <button key={entry.id} onClick={()=>onSelect(entry.section)}>{entry.label}</button>
  )}</nav>;
  export const GeneralSettings=()=>null;
  export const ThemeSettings=()=>null;
  export const PluginFrontend=()=>null;
  export const PluginSettingsItemSlot=()=>null;
  export const useApplicationContributions=()=>({
    items:[{id:"fixture.models",handle:"models",content:{props:{sectionId:"models"},title:"Models"}}],
    error:"",render:(_items,props)=><div data-models-page data-initial-page={props.initialPage}>Models body</div>,
  });
  export const Box=()=>null,Bell=Box,Palette=Box,Plug=Box,
    SlidersHorizontal=Box,Users=Box,Folder=Box,Globe2=Box,ShieldCheck=Box;
`;
const compiled = await build({
  stdin: {
    resolveDir: plugin,
    sourcefile: "settings-refresh-fixture.tsx",
    loader: "tsx",
    contents: `
      import React,{useState,useEffect} from "react";
      import {createRoot} from "react-dom/client";
      import i18next from "i18next";
      import {initReactI18next,I18nextProvider} from "react-i18next";
      import {ApplicationPlatformProvider} from "@yomni/plugin-sdk/application-react-context";
      import {SettingsPage} from "./ui/SettingsPage";
      import {WorkbenchPages,workbenchPageTarget} from "../conversation-views/ui/app/workbench-pages";
      const i18n=i18next.createInstance();
      await i18n.use(initReactI18next).init({lng:"en",fallbackLng:"en",resources:{en:{core:{}}}});
      const requests=[],channels=new Map(),platforms=new Map(),commits=[];
      let nextChannel=0,mounts=0,unmounts=0;
      function platform(owner){
        if(!platforms.has(owner))platforms.set(owner,{services:{
          call(alias,method,input,options){
            if(alias!=="pluginCatalog"||!["list","settings"].includes(method))
              throw new Error("Unexpected call: "+alias+"."+method);
            return new Promise((resolve,reject)=>requests.push({
              id:requests.length+1,owner,alias,method,scope:options?.scope,
              resolve,reject,settled:false,
            }));
          },
          async open(request){
            if(request.alias!=="pluginCatalog"||request.kind!=="subscription"||request.method!=="changed")
              throw new Error("Unexpected subscription");
            const id=String(++nextChannel);
            channels.set(id,{owner,queue:[],pending:null});
            return {id};
          },
          next(id){
            const channel=channels.get(id);
            if(!channel)return Promise.resolve({done:true});
            if(channel.queue.length)return Promise.resolve(channel.queue.shift());
            return new Promise(resolve=>channel.pending=resolve);
          },
          async close(id){
            const channel=channels.get(id);
            channels.delete(id);
            channel?.pending?.({done:true});
          },
        }});
        return platforms.get(owner);
      }
      function emit(event){
        for(const channel of channels.values()){
          const value={done:false,value:event};
          if(channel.pending){const resolve=channel.pending;channel.pending=null;resolve(value);}
          else channel.queue.push(value);
        }
      }
      function reply(ids,label,{theme=false,error=false}={}){
        for(const id of ids){
          const request=requests.find(item=>item.id===id);
          if(!request||request.settled)throw new Error("Unknown or settled request "+id);
          request.settled=true;
          if(error){request.reject(new Error("Expected read failure"));continue;}
          request.resolve(request.method==="settings"
            ?[{id:"fixture.page",title:label,renderMode:"host-injection"}]
            :{plugins:[{manifest:{id:"fixture.page",...(theme?{theme:{}}:{})}}]});
        }
      }
      function ObservedSettings(props){
        useEffect(()=>{mounts++;return()=>{unmounts++;};},[]);
        return <SettingsPage {...props}/>;
      }
      function App(){
        const [scope,setScope]=useState({owner:"owner-a",projectId:"project-a",sessionId:"session-a"});
        const [visible,setVisible]=useState(true);
        const [route,setRoute]=useState({section:"general",initialPage:""});
        const target=workbenchPageTarget({workbench:"home",settings:visible?route.section:null,
          settingsPage:route.initialPage,settingsPresentation:"page",sessionId:scope.sessionId});
        window.fixture={scope:setScope,visible:setVisible,emit,reply,
          route:patch=>setRoute(current=>({...current,...patch})),
          lifetimes:()=>({mounts,unmounts}),
          requests:()=>requests.map(({id,owner,alias,method,scope,settled})=>({id,owner,alias,method,scope,settled})),
          channels:()=>[...channels.values()].map(({owner})=>owner),commits};
        return <I18nextProvider i18n={i18n}><ApplicationPlatformProvider platform={platform(scope.owner)}>
          <WorkbenchPages scopeKey={JSON.stringify(["account-a",scope.projectId,"mode-a"])} pageKey={target.key}
            page={visible?<ObservedSettings projectId={scope.projectId} sessionId={scope.sessionId}
              section={route.section} initialPage={route.initialPage}
              onSectionChange={section=>setRoute({section,initialPage:""})}/>:null}>
            <div data-native-chat>Native chat</div>
          </WorkbenchPages>
        </ApplicationPlatformProvider></I18nextProvider>;
      }
      const root=document.getElementById("root");
      new MutationObserver(()=>commits.push(root.textContent)).observe(root,{subtree:true,childList:true,characterData:true});
      createRoot(root).render(<App/>);
    `,
  },
  bundle: true,
  write: false,
  platform: "browser",
  format: "esm",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"development"' },
  loader: { ".css": "empty" },
  alias: {
    "@yomni/plugin-sdk/application-react-context": join(
      sdk,
      "application-react-context.tsx",
    ),
    "@yomni/plugin-sdk/application-clients": join(
      sdk,
      "application-clients.ts",
    ),
    "@yomni/ui-runtime/latest-refresh": join(
      repo,
      "packages/ui-runtime/src/latest-refresh.ts",
    ),
    "@yomni/ui-runtime/theme": join(repo, "packages/ui-runtime/src/theme.ts"),
  },
  plugins: [
    {
      name: "settings-visual-shell",
      setup(builder) {
        builder.onResolve(
          {
            filter:
              /^(?:@yomni\/ui-runtime|@yomni\/ui\/(?:settings-workspace|provider|icons)|@yomni\/plugin-sdk\/react|\.\/(?:GeneralSettings|ThemeSettings|SettingsNavigation))$/,
          },
          () => ({ path: "settings-shell", namespace: "settings-shell" }),
        );
        builder.onLoad({ filter: /.*/, namespace: "settings-shell" }, () => ({
          contents: shell,
          loader: "tsx",
          resolveDir: repo,
        }));
      },
    },
  ],
});
const server = createServer((_request, response) => {
  response.setHeader("Content-Type", "text/html");
  response.end(
    `<div id="root"></div><script type="module">${compiled.outputFiles[0].text}</script>`,
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let browser;
const result = { artifacts, passed: false, errors: [], checks: [] };
try {
  browser = await chromium.launch({
    channel: (process.env.YOMNI_E2E_BROWSER_CHANNEL ?? process.env.YOMNI_E2E_BROWSER_CHANNEL) || "chrome",
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) =>
    result.errors.push({ message: error.message, stack: error.stack }),
  );
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const requests = () => page.evaluate(() => window.fixture.requests());
  const count = async (expected) =>
    expect.poll(async () => (await requests()).length).toBe(expected);
  const settle = (ids, label, options = {}) =>
    page.evaluate(
      ({ ids, label, options }) => window.fixture.reply(ids, label, options),
      { ids, label, options },
    );
  const emit = (event) =>
    page.evaluate((event) => window.fixture.emit(event), event);
  const flush = () =>
    page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
  const title = (label) =>
    page.getByRole("button", { name: label, exact: true });

  await count(2);
  await expect
    .poll(() => page.evaluate(() => window.fixture.channels().length))
    .toBe(1);
  assert.deepEqual(
    (await requests()).map(({ method, scope }) => ({ method, scope })),
    [
      {
        method: "settings",
        scope: { projectId: "project-a", sessionId: "session-a" },
      },
      { method: "list", scope: { projectId: "project-a" } },
    ],
  );
  await settle([1, 2], "Initial page");
  await expect(title("Initial page")).toBeVisible();
  await title("Initial page").click();
  await expect(
    page.locator("[data-plugin-settings-host='fixture.page']"),
  ).toHaveCount(1);
  result.checks.push(
    "initial paired read and catalog-driven theme classification",
  );

  for (const event of [
    { kind: "content", owner: "fixture" },
    { kind: "connections", owner: "fixture" },
  ])
    await emit(event);
  await flush();
  assert.equal((await requests()).length, 2);
  for (let index = 0; index < 3; index++) {
    await title("settings.general").click();
    await title("Models").click();
    await expect(page.locator("[data-models-page]")).toBeVisible();
  }
  await title("Initial page").click();
  assert.equal(
    (await requests()).length,
    2,
    "Ordinary settings sections retain the mounted page and its declarations",
  );
  assert.deepEqual(await page.evaluate(() => window.fixture.lifetimes()), {
    mounts: 1,
    unmounts: 0,
  });
  result.checks.push(
    "real WorkbenchPages/PageTransition preserves one settings mount and its reads across ordinary sections",
  );

  let expected = 2;
  await page.evaluate(() =>
    window.fixture.route({ section: "models", initialPage: "advanced" }),
  );
  expected += 2;
  await count(expected);
  await settle([expected - 1, expected], "Explicit subpage");
  await expect(page.locator("[data-models-page]")).toHaveAttribute(
    "data-initial-page",
    "advanced",
  );
  assert.deepEqual(await page.evaluate(() => window.fixture.lifetimes()), {
    mounts: 2,
    unmounts: 1,
  });
  await title("settings.general").click();
  expected += 2;
  await count(expected);
  await settle([expected - 1, expected], "Returned page");
  await title("Returned page").click();
  assert.deepEqual(await page.evaluate(() => window.fixture.lifetimes()), {
    mounts: 3,
    unmounts: 2,
  });
  result.checks.push(
    "explicit initialPage replacement and return to the ordinary entry preserve remount/read semantics",
  );

  for (const [index, event] of [
    {},
    { kind: "future-kind", owner: "fixture" },
    { kind: "content", codeChanged: true, owner: "fixture" },
    { kind: "connections", codeChanged: true, owner: "fixture" },
  ].entries()) {
    await emit(event);
    expected += 2;
    await count(expected);
    await settle([expected - 1, expected], `Declaration ${index}`, {
      theme: index === 3,
    });
    await expect(title(`Declaration ${index}`)).toBeVisible();
  }
  await expect(
    page.locator("[data-plugin-settings-host='fixture.page']"),
  ).toHaveCount(0);
  result.checks.push(
    "default/unknown/codeChanged notifications reread and update theme IDs",
  );

  await emit({ owner: "burst-start" });
  expected += 2;
  await count(expected);
  const staleIds = [expected - 1, expected];
  await page.evaluate(() => {
    window.fixture.emit({ owner: "burst-a" });
    window.fixture.emit({ owner: "burst-b" });
    window.fixture.emit({ owner: "burst-c" });
  });
  await flush();
  assert.equal(
    (await requests()).length,
    expected,
    "Burst shares the current paired read",
  );
  await settle(staleIds, "Superseded page");
  expected += 2;
  await count(expected);
  await expect(title("Superseded page")).toHaveCount(0);
  await settle([expected - 1, expected], "Latest page");
  await expect(title("Latest page")).toBeVisible();
  assert.equal(
    await page.evaluate(() =>
      window.fixture.commits.some((text) => text.includes("Superseded page")),
    ),
    false,
  );
  result.checks.push(
    "burst keeps one in-flight pair, follows with one latest pair, and never commits the old answer",
  );

  await emit({ owner: "old-scope" });
  expected += 2;
  await count(expected);
  const oldScopeIds = [expected - 1, expected];
  await page.evaluate(() =>
    window.fixture.scope({
      owner: "owner-a",
      projectId: "project-b",
      sessionId: "session-a",
    }),
  );
  expected += 2;
  await count(expected);
  await settle([expected - 1, expected], "Scope B page");
  await expect(title("Scope B page")).toBeVisible();
  await settle(oldScopeIds, "Old scope page");
  await flush();
  await expect(title("Scope B page")).toBeVisible();
  assert.equal(
    await page.evaluate(() =>
      window.fixture.commits.some((text) => text.includes("Old scope page")),
    ),
    false,
  );
  result.checks.push(
    "project replacement remounts settings, rereads and invalidates old success commits",
  );
  assert.deepEqual(await page.evaluate(() => window.fixture.lifetimes()), {
    mounts: 4,
    unmounts: 3,
  });

  await page.evaluate(() =>
    window.fixture.scope({
      owner: "owner-a",
      projectId: "project-b",
      sessionId: "session-b",
    }),
  );
  expected += 2;
  await count(expected);
  await settle([expected - 1, expected], "New session page");
  await expect(title("New session page")).toBeVisible();
  assert.deepEqual(await page.evaluate(() => window.fixture.lifetimes()), {
    mounts: 5,
    unmounts: 4,
  });
  result.checks.push(
    "session replacement remounts settings and rereads without changing project",
  );

  await emit({ owner: "old-handle" });
  expected += 2;
  await count(expected);
  const oldHandleIds = [expected - 1, expected];
  await page.evaluate(() =>
    window.fixture.scope({
      owner: "owner-b",
      projectId: "project-b",
      sessionId: "session-b",
    }),
  );
  expected += 2;
  await count(expected);
  assert.equal((await requests()).at(-1).owner, "owner-b");
  await settle([expected - 1, expected], "New handle page");
  await expect(title("New handle page")).toBeVisible();
  await settle(oldHandleIds, "Old handle error", { error: true });
  await flush();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => window.fixture.channels()))
    .toEqual(["owner-b"]);
  assert.deepEqual(await page.evaluate(() => window.fixture.lifetimes()), {
    mounts: 5,
    unmounts: 4,
  });
  result.checks.push(
    "platform handle replacement releases the old subscription and invalidates old errors",
  );

  await emit({ owner: "current-error" });
  expected += 2;
  await count(expected);
  await settle([expected - 1, expected], "Current error", { error: true });
  await expect(page.getByRole("alert")).toBeVisible();
  await emit({ owner: "recovery" });
  expected += 2;
  await count(expected);
  await settle([expected - 1, expected], "Recovered page");
  await expect(title("Recovered page")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  result.checks.push(
    "current read errors remain visible and a later successful read recovers",
  );

  await emit({ owner: "unmount-pending" });
  expected += 2;
  await count(expected);
  await page.evaluate(() => window.fixture.visible(false));
  await expect(page.locator("main")).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => window.fixture.channels().length))
    .toBe(0);
  await settle([expected - 1, expected], "Unmounted page");
  await emit({ owner: "after-unmount" });
  await flush();
  assert.equal((await requests()).length, expected);
  assert.equal(
    await page.evaluate(() =>
      window.fixture.commits.some((text) => text.includes("Unmounted page")),
    ),
    false,
  );
  assert.deepEqual(result.errors, []);
  result.checks.push(
    "unmount releases the subscription and ignores pending answers",
  );
  result.requests = await requests();
  result.passed = true;
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  console.log(JSON.stringify({ ...result, requests: result.requests?.length }));
}
