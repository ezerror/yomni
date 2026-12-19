import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { createServer } from "node:http";

const stubs = {
  "./PluginUiProvider":
    "export const usePluginUi = () => ({projectId:'p',actions:{},codeRevisions:{},accountKey:'account',resolveProjectId:id=>id});",
  "./HostToolRenderer": `import * as React from 'react';
    export const loadRenderer = async () => ({active}) => React.createElement('output', null, active ? 'active' : 'paused');`,
  "react-i18next": "export const useTranslation = () => ({ i18n: { language: 'en' }, t: key => key });",
  "@yomni/plugin-sdk/application-clients": `
    export const observePluginChanges = fn => window.yomni.plugins.onUiChanged(fn);
    export const observePublicInteractions = fn => window.yomni.publicHost.onChanged(fn);
    export const scopedPlugins = (project,session) => ({ui:()=>window.yomni.plugins.uiList(project,session)});
    export const affectsPluginDeclarations = () => true;`,
  "../../theme":
    "export const pluginThemeSnapshot = () => ({mode:'light'}); export const THEME_CHANGE_EVENT='theme'; export const THEME_PACK_CHANGE_EVENT='pack';",
  "@yomni/ui/plugin-module": "export const preparePluginDependencies = async () => {}; export const loadPluginComponent = async () => null;",
  "@yomni/ui/primitives": "export const Button = 'button';",
  "@yomni/ui/public-dialog-styles": "export const publicDialogStyles = ''; export const focusRingReset = '';",
  "@yomni/ui/scroll-area.css?inline": "export default '';",
  "./host-panel-overlay": `export function createHostPanelOverlay(){
    const host=document.createElement('div'); host.dataset.overlay=''; document.body.append(host);
    return {host,shadow:host.attachShadow({mode:'open'}),menu:{dismiss(){},api:{}},dispose(){host.remove()}};
  }`,
};
const harness = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      import * as React from 'react';
      import {createRoot} from 'react-dom/client';
      import {HostPanelRenderer} from '../../packages/ui-runtime/src/features/plugin-ui/HostPanelRenderer';
      import {mountPublicInteractions} from '@yomni/plugin-sdk/public-interaction-view';
      const ui=new Set(), notices=new Set(), panels=new Map();
      window.failures=[]; window.catalogs=[];
      const subscribe=(set, listener)=>{set.add(listener); return ()=>set.delete(listener)};
      const descriptor={id:'example.panel',owner:'example',hostRenderer:'fixture'};
      let next=0;
      window.yomni={plugins:{
        onUiChanged:fn=>subscribe(ui,fn),
        uiList:async(project,session)=>{window.catalogs.push({project,session});return session?[descriptor]:[]},
        hostPanelOpen:async(request)=>{const token=String(++next);panels.set(token,{active:true,session:request.sessionId});return {token,projectId:'p',view:{title:'Panel',children:[]}}},
        hostPanelCall:async(token,operation,input)=>{
          const panel=panels.get(token);
          if(!panel && ['close','suspend','document-release'].includes(operation))return;
          if(!panel){window.failures.push({token,operation});throw Error('Host panel closed')}
          if(operation==='close'){
            panels.delete(token);
            for(const fn of [...notices]){fn();queueMicrotask(fn)}
            return;
          }
          if(operation==='suspend'){panel.active=false;return}
          if(operation==='resume'){panel.active=true;return}
          if(operation==='yomni.command.execute'){
            if(!panel.active){window.failures.push({token,operation:'inactive'});throw Error('Host panel inactive')}
            return [];
          }
        },
      },publicHost:{onChanged:fn=>subscribe(notices,fn)}};
      window.yomniPlatform={ui:{...window.yomni.plugins,hostRenderer:async()=>''},services:{}};
      window.missing=[];
      new MutationObserver(()=>{
        for (const panel of document.querySelectorAll('[data-host-plugin-panel]'))
          if (!panel.shadowRoot?.querySelector('output')) window.missing.push(panel.dataset.hostPluginPanel);
      }).observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['data-host-plugin-panel']});
      let root=createRoot(document.getElementById('root'));
      window.mount=(session)=>root.render(React.createElement(HostPanelRenderer,{
        owner:'example',request:{id:'example.panel',projectId:'p',sessionId:session,locale:'en'},
      }));
      window.notify=()=>{for(const fn of [...ui])fn({owner:'example'});for(const fn of [...notices])fn()};
      window.stats=()=>({panels:panels.size,subscriptions:notices.size});
      window.unmount=()=>root.unmount();
      window.testDisposedPresenter=()=>{
        let refresh, reads=0;
        const off=mountPublicInteractions({list:async()=>{reads++;return []},respond:async()=>{},action:async()=>{},onChanged:fn=>{refresh=fn;return ()=>{}}});
        off();refresh();return reads;
      };
      window.ready=true;
    `,
  },
  plugins: [
    {
      name: "fixture-dependencies",
      setup(builder) {
        builder.onResolve({ filter: /.*/ }, (args) => {
          if (args.path in stubs)
            return { path: args.path, namespace: "fixture" };
        });
        builder.onLoad({ filter: /.*/, namespace: "fixture" }, (args) => ({
          contents: stubs[args.path],
          loader: "js",
          resolveDir: process.cwd(),
        }));
      },
    },
  ],
  bundle: true,
  platform: "browser",
  format: "esm",
  write: false,
  define: { "process.env.NODE_ENV": '"production"' },
});
const server = createServer((request, response) => {
  response.setHeader(
    "Content-Type",
    request.url === "/" ? "text/html" : "text/javascript",
  );
  response.end(
    request.url === "/"
      ? '<div id="root"></div><script type="module" src="/harness.js"></script>'
      : harness.outputFiles[0].contents,
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let browser;
try {
  browser = await chromium.launch({
    headless: true,
    ...(process.platform === "win32" ? { channel: "msedge" } : {}),
  });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.waitForFunction(() => window.ready);
  for (let index = 0; index < 12; index++) {
    await page.evaluate(
      (session) => window.mount(session),
      index % 2 ? "session-b" : "session-a",
    );
    await expect(page.locator("output:visible")).toHaveText("active");
    await expect
      .poll(() => page.evaluate(() => window.stats().subscriptions))
      .toBe(1);
    await page.evaluate(() => window.notify());
    await expect(page.locator("output:visible")).toHaveText("active");
  }
  expect(
    await page.evaluate(() => window.catalogs.every((item) => !!item.session)),
  ).toBe(true);
  expect(await page.evaluate(() => window.catalogs.length)).toBeGreaterThan(0);
  await expect(page.locator("[data-overlay]")).toHaveCount(2);
  expect(await page.evaluate(() => window.missing)).toEqual([]);
  await page.evaluate(() => window.unmount());
  await expect(page.locator("[data-overlay]")).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => window.stats()))
    .toEqual({ panels: 0, subscriptions: 0 });
  expect(await page.evaluate(() => window.failures)).toEqual([]);
  expect(errors).toEqual([]);
  expect(await page.evaluate(() => window.testDisposedPresenter())).toBe(1);
  console.log(
    "Host panel lifecycle passed: 12 session switches, scoped invalidation, one active presenter, and queued refresh after close.",
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
