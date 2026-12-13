import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";

// The welcome should not query or subscribe to the executor catalog.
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
import {FixtureContext} from "@yomni/ui-runtime";
import {UiProvider} from "../../packages/ui/src/provider.tsx";
import {ConversationWelcome} from "./ui/features/chat/ConversationWelcome.tsx";
import "../../packages/ui/src/styles.css";
import "../../packages/ui/src/tokens.css";
import "../../packages/ui/src/settings-codex.css";
import "../../packages/ui/src/chat.css";
import "../../packages/ui/src/menu.css";

await i18next.init({lng:"en",fallbackLng:"en",resources:{en:{core:{}}}});
const requests=[];
const platform={services:{
  call(alias,method){requests.push({alias,method});return Promise.resolve({});},
  async open(request){requests.push(request);return {id:"unexpected"};},
  async next(){return {done:true};},async close(){}
}};
window.requests=()=>requests;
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
            'import React from "react";const empty=[];const panels={open(){}};export const FixtureContext=React.createContext({accountKey:"one",revisions:{}});export const usePluginUi=()=>React.useContext(FixtureContext);export const useMountedUiSlot=()=>empty;export const useSlotOwnerNames=()=>new Map();export const useActionBarLabels=()=>({});export const usePanels=()=>panels;export const usePluginView=()=>({});export const PluginView=()=>null;',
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
    const project = page.getByText("Default project", { exact: true });
    await expect(project).toBeVisible();
    await expect(trigger).toHaveCount(0);
    await page.evaluate(() => {
      window.globalChanged("yomni.memory");
      window.globalChanged("yomni.channels");
    });
    for (const scope of [
      { projectId: "other-project" },
      { sessionId: "other-session" },
      { accountKey: "two" },
    ]) {
      await page.evaluate((scope) => {
        window.scope(scope);
        return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      }, scope);
      await expect(project).toBeVisible();
      await expect(trigger).toHaveCount(0);
    }
    assert.deepEqual(await page.evaluate(() => window.requests()), []);
    await page.setViewportSize({ width: 390, height: 650 });
    await expect(project).toBeVisible();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: join(artifacts, theme + "-narrow.png"), fullPage: true });
    assert.deepEqual(errors, [], `${theme}: no browser runtime errors`);
    await page.close();
    results.push(
      `${theme}: project remains visible without a role menu or catalog calls across scope changes`,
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
