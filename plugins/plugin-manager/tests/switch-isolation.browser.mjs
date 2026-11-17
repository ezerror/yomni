import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";

// Real React, hook, public SDK transport/client, list, Switch and styles. Only
// native service replies are doubled; requests remain pending until settled.
const root = fileURLToPath(new URL("../../../", import.meta.url));
const plugin = join(root, "plugins/plugin-manager");
const sdk = join(root, "packages/plugin-sdk/src");
const ui = join(root, "packages/ui/src");
const sourceRef = process.argv
  .find((arg) => arg.startsWith("--source-ref="))
  ?.slice(13);
const source = `
import React from "react";
import {createRoot} from "react-dom/client";
import i18next from "i18next";
import {I18nextProvider} from "react-i18next";
import {ApplicationPlatformProvider} from "@yomni/plugin-sdk/application-react-context";
import {scopedPlugins} from "@yomni/plugin-sdk/application-clients";
import {UiProvider} from "../../packages/ui/src/provider.tsx";
import {usePluginSettings} from "./ui/usePluginSettings.ts";
import {ExtensionList} from "./ui/ExtensionList.tsx";
import "../../packages/ui/src/styles.css";
import "../../packages/ui/src/tokens.css";
import "../../packages/ui/src/settings-codex.css";
import "../../packages/ui/src/collection.css";
import "../../packages/ui/src/extension-presentation.css";

await i18next.init({lng:"en",fallbackLng:"en",resources:{en:{core:{}}}});
const catalog = {plugins:["Alpha","Beta"].map((name,index)=>({
  manifest:{id:index===0?"example.alpha":"example.beta",name,kind:"plugin",version:"1.0.0"},
  enabled:true,granted:true,origin:"bundled",toolDefinitions:[],skills:[]
})),errors:[]};
const requests=[];
const subscriptions=new Map();
let subscriptionId=0;
const platform={services:{
  async call(alias,method,input){
    if(alias==="pluginCatalog"&&method==="list")return structuredClone(catalog);
    if(alias==="pluginManagement"&&method==="setEnabled"){
      return new Promise((resolve,reject)=>requests.push({id:input.id,enabled:input.enabled,resolve,reject,settled:false}));
    }
    throw new Error("Unexpected service operation: "+alias+"."+method);
  },
  async open(request){
    if(request.alias!=="pluginCatalog"||request.kind!=="subscription"||request.method!=="changed")throw new Error("Unexpected subscription");
    const id=String(++subscriptionId);subscriptions.set(id,{});return {id};
  },
  next(id){return new Promise(resolve=>{subscriptions.get(id).resolve=resolve;});},
  async close(id){subscriptions.get(id)?.resolve?.({done:true});subscriptions.delete(id);}
}};
const client=scopedPlugins(null,undefined,platform);
window.settle=(id,success=true)=>{
  const request=requests.find(request=>request.id===id&&!request.settled);
  if(!request)throw new Error("No pending request: "+id);
  request.settled=true;
  if(success){catalog.plugins.find(item=>item.manifest.id===id).enabled=request.enabled;request.resolve();}
  else request.reject(new Error("Expected fixture failure"));
};
window.requests=()=>requests.map(({id,enabled,settled})=>({id,enabled,settled}));
function App(){
  const state=usePluginSettings("fixture");
  const change=item=>state.perform(()=>client.setEnabled({id:item.manifest.id,enabled:!item.enabled}),undefined,item.manifest.id);
  window.repeat=id=>{const item=state.snapshot.plugins.find(item=>item.manifest.id===id);void change(item);void change(item);};
  window.beginGlobal=()=>void state.perform(()=>new Promise(resolve=>{window.finishGlobal=resolve;}));
  return <><ExtensionList plugins={state.snapshot.plugins} busy={state.busy} pendingPluginIds={state.pendingPluginIds}
    enabled={item=>item.enabled&&item.granted} onTogglePlugin={item=>void change(item)} onSelect={()=>{}}/>
    <output aria-label="Operation error">{state.errorCause?"failed":""}</output></>;
}
const theme=new URLSearchParams(location.search).get("theme")==="dark"?"dark":"light";
createRoot(document.getElementById("root")).render(<React.StrictMode><I18nextProvider i18n={i18next}>
  <ApplicationPlatformProvider platform={platform}><UiProvider theme={theme} locale="en" density="compact" className="yomni-settings-codex"
    style={{padding:16,minHeight:"100vh",background:"var(--yomni-page)"}}><App/></UiProvider></ApplicationPlatformProvider>
</I18nextProvider></React.StrictMode>);
`;

const fixture = await build({
  stdin: {
    contents: source,
    resolveDir: plugin,
    sourcefile: "switch-isolation.tsx",
    loader: "tsx",
  },
  bundle: true,
  write: false,
  outdir: "switch-isolation-fixture",
  platform: "browser",
  format: "esm",
  target: "es2022",
  jsx: "automatic",
  alias: {
    "@yomni/ui/extension-presentation": join(ui, "extension-presentation.tsx"),
    "@yomni/ui/primitives": join(ui, "primitives.tsx"),
    "@yomni/ui/icons": join(ui, "icons.tsx"),
    "@yomni/plugin-sdk/application-react-context": join(
      sdk,
      "application-react-context.tsx",
    ),
    "@yomni/plugin-sdk/application-clients": join(
      sdk,
      "application-clients.ts",
    ),
  },
  plugins: [
    {
      name: "shared-control-styles",
      setup(build) {
        // The base file also imports unrelated generated tool forms. Keep its
        // actual control rules and explicitly load the catalog's owning styles.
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
      },
    },
    ...(sourceRef
      ? [
          {
            name: "comparison-source",
            setup(build) {
              build.onLoad(
                {
                  filter:
                    /[\\/]plugin-manager[\\/]ui[\\/](?:usePluginSettings\.ts|ExtensionList\.tsx)$/,
                },
                ({ path }) => ({
                  contents: execFileSync(
                    "git",
                    [
                      "show",
                      `${sourceRef}:${relative(root, path).replaceAll("\\", "/")}`,
                    ],
                    { cwd: root, encoding: "utf8", windowsHide: true },
                  ),
                  resolveDir: dirname(path),
                  loader: path.endsWith("tsx") ? "tsx" : "ts",
                }),
              );
            },
          },
        ]
      : []),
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
      '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script>',
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let browser;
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
      viewport: { width: 900, height: 650 },
    });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(
      `http://127.0.0.1:${server.address().port}/?theme=${theme}`,
    );
    const alpha = page.getByRole("switch", { name: "Alpha", exact: true });
    const beta = page.getByRole("switch", { name: "Beta", exact: true });
    await expect(alpha).toBeChecked();
    await expect(beta).toBeChecked();
    const appearance = () =>
      beta.evaluate((element) => ({
        checked: element.getAttribute("aria-checked"),
        disabled: element.disabled,
        opacity: getComputedStyle(element).opacity,
        background: getComputedStyle(element).backgroundColor,
        thumb: getComputedStyle(element.querySelector(".yomni-switch-thumb"))
          .transform,
      }));
    // Let the initial spring and background transition settle before comparison.
    await page.waitForTimeout(350);
    const untouched = await appearance();
    await alpha.click();
    await expect(alpha).toBeDisabled();
    await expect(
      beta,
      "another plugin must remain interactive while Alpha is pending",
    ).toBeEnabled();
    const frames = await beta.evaluate(
      (element) =>
        new Promise((resolve) => {
          const values = [];
          const sample = () => {
            values.push({
              checked: element.getAttribute("aria-checked"),
              disabled: element.disabled,
              opacity: getComputedStyle(element).opacity,
              background: getComputedStyle(element).backgroundColor,
              thumb: getComputedStyle(element.querySelector(".yomni-switch-thumb"))
                .transform,
            });
            if (values.length < 16) requestAnimationFrame(sample);
            else resolve(values);
          };
          requestAnimationFrame(sample);
        }),
    );
    for (const frame of frames)
      assert.deepEqual(
        frame,
        untouched,
        `${theme}: unrelated switch paint and thumb stay unchanged throughout pending`,
      );
    await page.evaluate(() => window.repeat("example.alpha"));
    await expect
      .poll(() => page.evaluate(() => window.requests().length))
      .toBe(1);
    await page.evaluate(() => window.settle("example.alpha"));
    await expect(alpha).toBeEnabled();
    await expect(alpha).not.toBeChecked();
    assert.deepEqual(
      await appearance(),
      untouched,
      `${theme}: catalog refresh leaves Beta unchanged`,
    );

    await alpha.click();
    await expect(alpha).toBeDisabled();
    await page.evaluate(() => window.settle("example.alpha", false));
    await expect(alpha).toBeEnabled();
    await expect(alpha).not.toBeChecked();
    await expect(page.getByLabel("Operation error")).toHaveText("failed");
    assert.deepEqual(
      await appearance(),
      untouched,
      `${theme}: failure leaves Beta unchanged`,
    );

    await alpha.click();
    await expect(alpha).toBeDisabled();
    await beta.click();
    await expect(beta).toBeDisabled();
    await expect
      .poll(() =>
        page.evaluate(
          () => window.requests().filter((request) => !request.settled).length,
        ),
      )
      .toBe(2);
    await page.evaluate(() => window.settle("example.alpha"));
    await expect(alpha).toBeEnabled();
    await expect(alpha).toBeChecked();
    await expect(
      beta,
      "Alpha completion must not release Beta's pending operation",
    ).toBeDisabled();
    await expect(beta).toBeChecked();
    await page.evaluate(() => window.settle("example.beta"));
    await expect(beta).toBeEnabled();
    await expect(beta).not.toBeChecked();

    await page.evaluate(() => window.beginGlobal());
    await expect(alpha).toBeDisabled();
    await expect(beta).toBeDisabled();
    await page.evaluate(() => window.finishGlobal());
    await expect(alpha).toBeEnabled();
    await expect(beta).toBeEnabled();
    assert.deepEqual(errors, [], `${theme}: no browser runtime errors`);
    await page.close();
    console.log(
      `${theme}: isolated pending switches, success, failure, duplicate suppression, concurrent completion and global busy passed`,
    );
  }
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
