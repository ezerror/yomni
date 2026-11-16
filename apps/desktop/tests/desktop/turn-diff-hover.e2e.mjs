import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { resolve } from "node:path";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import assert from "node:assert/strict";

// Exercise the actual shipped diff inside the hover surface; IPC is the only stub.
const reviewSource = await readFile(
  resolve("../../plugins/git/dist/ui/host.js"),
  "utf8",
);
const harness = await build({
  alias: {
    react: resolve("../../node_modules/react"),
    "react-dom": resolve("../../node_modules/react-dom"),
  },
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      import React from "react";
      import {createRoot} from "react-dom/client";
      import {UiProvider} from "@yomni/ui";
      import "@yomni/ui/styles.css";
      import {PluginMessageAttachments} from "./../../plugins/workbench/src/frontend/features/plugin-ui/PluginMessageAttachments";
      const root=createRoot(document.getElementById("app"));
      window.opens=[]; window.mounts=0; window.closes=0;
      window.render=(theme="light")=>root.render(React.createElement(UiProvider,{theme,density:"compact",motion:"reduced"},
        React.createElement(PluginMessageAttachments,{items:[{owner:"yomni.git",id:"yomni.git.panel",resource:'{"runId":"run"}'}]})));
      window.render(); window.ready=true;
    `,
  },
  bundle: true,
  format: "esm",
  outfile: "harness.js",
  write: false,
  loader: {
    ".ttf": "dataurl",
    ".woff2": "dataurl",
    ".woff": "dataurl",
    ".svg": "dataurl",
  },
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [
    {
      name: "preview-host",
      setup(b) {
        b.onResolve(
          {
            filter:
              /react-i18next$|PanelProvider$|PluginUiProvider$|HostPanelRenderer$/,
          },
          (args) => ({ path: args.path, namespace: "preview-host" }),
        );
        b.onLoad({ filter: /.*/, namespace: "preview-host" }, (args) => ({
          resolveDir: process.cwd(),
          contents: args.path.endsWith("HostPanelRenderer")
            ? `
          import React,{useState,useEffect} from "react";
          import {createPortal} from "react-dom";
          import {useUi} from "@yomni/ui";
          import {loadTrustedComponent} from "./../../plugins/workbench/src/frontend/features/plugin-ui/trusted-renderer-module";
          const pending=fetch("/review.js").then(r=>r.text()).then(loadTrustedComponent);
          export function HostPanelRenderer({request,loadingFallback}){
            const [root,setRoot]=useState(null),[Component,setComponent]=useState(null);
            const {theme}=useUi();
            useEffect(()=>{let alive=true;window.mounts++;pending.then(c=>{if(alive)setComponent(()=>c)});return()=>{alive=false;window.closes++}},[]);
            const preview={preview:true,selected:{path:"src/features/chat/example.ts",status:"modified",added:1,removed:1,before:"const value = 1;\\n",after:"const value = 2; // "+"x".repeat(160)+"\\n"}};
            const data={runId:"run",added:2,removed:1,files:[{path:"src/features/chat/example.ts",status:"modified",added:1,removed:1},{path:"index.html",status:"added",added:1,removed:0}]};
            const [api]=useState(()=>({command:{execute:async(id,args)=>{if(id.endsWith(".preview"))return preview;window.opens.push([id,args]);}},toast:{show:async()=>{}}}));
            const colors=theme==="dark"?{page:"#18181b",card:"#222225",ink:"#e4e4e7",muted:"#a1a1aa",line:"#343438",soft:"#2a2a30"}:{page:"#fff",card:"#f8f9fb",ink:"#242831",muted:"#747b87",line:"#e3e6eb",soft:"#f0f3f7"};
            return React.createElement("div",{style:{height:"100%"},ref:el=>{if(el&&!el.shadowRoot)setRoot(el.attachShadow({mode:"open"}))}},
              root&&createPortal(Component?React.createElement(Component,{api,snapshot:{locale:"zh-CN",slot:"message",theme:{mode:theme,colors},view:{title:"",children:[],data}}}):loadingFallback,root));
          }
        `
            : args.path === "react-i18next"
              ? `export const useTranslation=()=>({i18n:{language:"en"},t:(key,v={})=>({"review.summary.edited":"Edited "+v.count+" files","review.summary.view":"View changes","review.summary.title":"Turn changes"}[key]??key)});`
              : args.path.endsWith("PluginUiProvider")
                ? `export const usePluginUi=()=>({projectId:"project",sessionId:"session",descriptors:window.disabled?[]:[{id:"yomni.git.panel",owner:"yomni.git",slot:"yomni.ui.panel",hostRenderer:"review",messagePresentation:true}]});`
                : `export const usePanels=()=>({open:(...args)=>window.opens.push(args),moveToRegion:()=>{}});`,
        }));
      },
    },
  ],
});
const server = createServer((req, res) => {
  res.setHeader(
    "Content-Type",
    req.url === "/"
      ? "text/html"
      : req.url.endsWith(".css")
        ? "text/css"
        : "text/javascript",
  );
  res.end(
    req.url === "/"
      ? '<meta charset="utf-8"><link rel="stylesheet" href="/harness.css"><style>body{margin:0;padding:24px}#app{max-width:760px}</style><div id="app"></div><script type="module" src="/harness.js"></script>'
      : req.url === "/review.js"
        ? reviewSource
        : harness.outputFiles.find((f) =>
            f.path.endsWith(req.url.endsWith(".css") ? ".css" : ".js"),
          ).contents,
  );
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
let browser;
try {
  browser = await chromium.launch({
    headless: true,
    ...(process.platform === "win32" ? { channel: "msedge" } : {}),
  });
  const page = await browser.newPage({ viewport: { width: 900, height: 680 } });
  const errors = [];
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.error(e.message);
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.waitForFunction(() => window.ready);
  const row = page.locator(".turn-changes-file").first();
  await expect(row.locator(".turn-changes-path")).toHaveText(
    "src/features/chat/example.ts",
  );
  await row.hover();
  await expect(page.locator(".review-hover-preview")).toBeVisible();
  await expect(page.locator(".review-hover-body")).toContainText("const value");
  const popup = page.locator(".turn-changes-preview-popover");
  await popup.hover();
  await page.waitForTimeout(450);
  await expect(popup).toBeVisible();
  assert.equal(await popup.evaluate((el) => el.matches(":popover-open")), true);
  await mkdir("artifacts/desktop/turn-diff-hover", { recursive: true });
  await page.screenshot({
    path: "artifacts/desktop/turn-diff-hover/light.png",
  });
  await page.evaluate(() => window.render("dark"));
  await expect(page.locator(".review-hover-preview")).toHaveCSS(
    "color",
    "rgb(228, 228, 231)",
  );
  await page.screenshot({ path: "artifacts/desktop/turn-diff-hover/dark.png" });
  await page.keyboard.press("Escape");
  await expect(popup).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.closes)).toBe(0);
  await row.focus();
  await expect(popup).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(popup).toHaveCount(0);
  assert.deepEqual(await page.evaluate(() => window.opens.at(-1)), [
    "yomni.git.review.open",
    { runId: "run", path: "src/features/chat/example.ts" },
  ]);
  await page.setViewportSize({ width: 400, height: 560 });
  await page.mouse.move(0, 0);
  await row.hover();
  await expect(popup).toBeVisible();
  const bounds = await popup.boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 400);
  await page.mouse.move(0, 0);
  await expect(popup).toHaveCount(0);
  await page.evaluate(() => {
    window.disabled = true;
    window.render();
  });
  await expect(row).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.closes)).toBe(1);
  assert.deepEqual(errors, []);
  console.log(
    "PASS: shipped diff, hover transfer, theme switch, ShadowRoot, Escape, keyboard open, narrow viewport and unmount",
  );
} finally {
  await browser?.close();
  await new Promise((r) => server.close(r));
}
