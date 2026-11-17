import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { resolve } from "node:path";
import { createServer } from "node:http";
import { mkdir } from "node:fs/promises";
import assert from "node:assert/strict";
const bundle = await build({
  alias: {
    react: resolve("../../node_modules/react"),
    "react-dom": resolve("../../node_modules/react-dom"),
    "@yomni/ui": "@yomni/ui",
  },
  stdin: {
    resolveDir: process.cwd(),
    contents: `
import React from "react";
import {createRoot} from "react-dom/client";
import {UiProvider,ModelSelector,PromptInputSurface,PromptInputToolbar,PromptInputActions,ChatToolbarButton,PromptInputSubmit} from "@yomni/ui";
import "@yomni/ui/styles.css";
import "./../../plugins/workbench/src/frontend/features/chat/composer.css";
import "./../../plugins/workbench/src/frontend/features/chat/messages.css";
import {ApprovalModeMenu} from "./../../plugins/workbench/src/frontend/features/chat/ApprovalModeMenu";
import {RunStatistics} from "./../../plugins/workbench/src/frontend/features/chat/RunStatistics";
import {TurnChangesCard} from "../../plugins/git/ui/TurnChangesCard";
import {reviewController} from "../../plugins/git/ui/review-controller";
import "../../plugins/git/ui/turn-changes.css";
function TurnChanges({summary}) {return React.createElement(TurnChangesCard,{snapshot:{locale:"en",view:{data:{...summary,reviewScope:"preview"}}},api:{command:{execute:async(id,args)=>{if(id.endsWith(".open")){const path=reviewController("preview").getSnapshot().navigation?.path;window.opens.push(["yomni.git.panel","Turn changes",path?summary.files.find(f=>f.path===path)?.resource:summary.resource]);}}},toast:{show:async()=>{}}}})}
window.opens=[];
const root=createRoot(document.getElementById("app"));let key=0;
window.showSummary=files=>root.render(React.createElement(TurnChanges,{key:++key,summary:{owner:"yomni.git",panelId:"yomni.git.panel",resource:"turn-resource",runId:"run",files,added:3,removed:1}}));

const h=React.createElement;
window.showResponsive=(theme="light",mount=root,portalContainer)=>mount.render(h(UiProvider,{theme,density:"compact",portalContainer},
h("div",{className:"workspace",style:{container:"conversation / inline-size"}},
h(TurnChanges,{summary:{owner:"yomni.git",panelId:"yomni.git.panel",files:[{path:"very/long/path/example-file.ts",added:3,removed:1}],added:3,removed:1}}),
h(RunStatistics,{cumulative:true,metrics:{model:"very-long-model-name",durationMs:10200,usage:{inputTokens:64000,outputTokens:2000,cacheReadTokens:62000}}}),
h(PromptInputSurface,{className:"composer"},
h("textarea",{placeholder:"Tell Yomni what you want to accomplish…"}),
h(PromptInputToolbar,null,
h(ChatToolbarButton,{"aria-label":"Add"},"+"),
h(ApprovalModeMenu),
h(PromptInputActions,null,
h(ModelSelector,{locale:"en",models:[{id:"test",label:"GPT-6.1 Sol",provider:"OpenAI"}],value:"test",onValueChange:()=>{},reasoningOptions:[{value:"low",label:"Light"}],reasoningValue:"low"}),
h("div",{className:"context-usage"},h("button",{"aria-label":"Context"},"◌",h("span",null,"4%"))),
h(ChatToolbarButton,{"aria-label":"Voice"},"♩"),
h(PromptInputSubmit,{"aria-label":"Send"},"↑")))))));
window.showShadow=async theme=>{
 root.unmount();
 const host=document.getElementById("app");
 const shadow=host.attachShadow({mode:"open"});
 const style=document.createElement("style");
 style.textContent=await (await fetch("/harness.css")).text();
 shadow.append(style);
 const mount=document.createElement("div"),portal=document.createElement("div");
 shadow.append(mount,portal);
 window.showResponsive(theme,createRoot(mount),portal);
};
window.ready=true;
`,
  },
  loader: {
    ".svg": "dataurl",
    ".woff2": "dataurl",
    ".woff": "dataurl",
    ".ttf": "dataurl",
  },
  bundle: true,
  format: "esm",
  outfile: "harness.js",
  write: false,
  plugins: [
    {
      name: "test-host-context",
      setup(b) {
        b.onResolve({ filter: /TurnChangePreview$/ }, () => ({
          path: "preview",
          namespace: "card-preview",
        }));
        b.onLoad({ filter: /.*/, namespace: "card-preview" }, () => ({
          contents: "export const TurnChangePreview=({children})=>children;",
        }));
        b.onResolve(
          {
            filter:
              /^react-i18next$|PanelProvider$|PluginUiProvider$|HostPanelRenderer$|useApprovalMode$|FullAccessConfirmation$/,
          },
          (args) => ({ path: args.path, namespace: "test-host" }),
        );
        b.onLoad({ filter: /.*/, namespace: "test-host" }, (args) => ({
          contents: args.path.endsWith("HostPanelRenderer")
            ? "export const HostPanelRenderer=()=>null;"
            : args.path.endsWith("useApprovalMode")
              ? 'export const useApprovalMode=()=>({mode:"full",busy:false,update:()=>{}});'
              : args.path.endsWith("FullAccessConfirmation")
                ? "export const FullAccessConfirmation=()=>null;"
                : args.path === "react-i18next"
                  ? 'export const useTranslation=()=>({i18n:{language:"en"},t:(key,vars={})=>({"review.summary.single":"Edited "+vars.file,"review.summary.edited":"Edited "+vars.count+" files","review.summary.view":"View changes","review.summary.title":"Turn changes","review.summary.more":"Show "+vars.count+" more "+(vars.count===1?"file":"files"),"review.summary.collapse":"Collapse files"}[key]??key)});'
                  : args.path.endsWith("PluginUiProvider")
                    ? 'export const usePluginUi=()=>({descriptors:[{id:"yomni.git.panel",owner:"yomni.git",slot:"yomni.ui.panel"}]});'
                    : "export const usePanels=()=>({open:(...args)=>window.opens.push(args),moveToRegion:()=>{}});",
        }));
      },
    },
  ],
});
const server = createServer((req, res) => {
  const css = req.url === "/harness.css";
  res.setHeader(
    "Content-Type",
    req.url === "/" ? "text/html" : css ? "text/css" : "text/javascript",
  );
  res.end(
    req.url === "/"
      ? '<link rel="stylesheet" href="/harness.css"><style>*{box-sizing:border-box}body{font:14px system-ui;padding:30px;--yomni-line:#ddd;--yomni-ink:#242831;--yomni-muted:#747b87;--yomni-card:#fff;--yomni-page:#fff;--yomni-control:#fafafa;--yomni-soft:#eee}#app{max-width:760px}</style><div id="app"></div><script type="module" src="/harness.js"></script>'
      : bundle.outputFiles.find((file) =>
          file.path.endsWith(css ? ".css" : ".js"),
        ).contents,
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let browser;
try {
  browser = await chromium.launch({
    headless: true,
    ...((process.env.YOMNI_TEST_BROWSER)
      ? {
          executablePath:
            process.env.YOMNI_TEST_BROWSER,
        }
      : process.platform === "win32"
        ? { channel: "msedge" }
        : {}),
  });
  const page = await browser.newPage();
  page.on("pageerror", (error) => console.error(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.waitForFunction(() => window.ready);
  const single = [
    {
      path: "src/app.ts",
      status: "modified",
      added: 3,
      removed: 1,
      resource: "file-resource",
    },
  ];
  await page.evaluate((files) => window.showSummary(files), single);
  const title = page.getByRole("button", { name: /Edited app.ts/ });
  await expect(title).toBeVisible();
  await expect(
    page.getByRole("button", { name: "View changes", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".turn-changes-files")).toHaveCount(0);
  await expect(page.locator(".turn-changes-hover")).toHaveCSS(
    "visibility",
    "hidden",
  );
  const baseBackground = await title.evaluate(
    (node) => getComputedStyle(node).backgroundColor,
  );
  const cardBackground = await page
    .locator(".turn-changes header")
    .evaluate((node) => getComputedStyle(node).backgroundColor);
  await title.hover();
  assert.notEqual(
    await page
      .locator(".turn-changes header")
      .evaluate((node) => getComputedStyle(node).backgroundColor),
    cardBackground,
  );
  await expect(title).toHaveCSS("background-color", baseBackground);
  await expect(page.locator(".turn-changes-hover")).toHaveCSS(
    "visibility",
    "visible",
  );
  await page.mouse.move(0, 0);
  await title.focus();
  await expect(page.locator(".turn-changes-hover")).toHaveCSS(
    "visibility",
    "visible",
  );
  await page.keyboard.press("Enter");
  assert.deepEqual(await page.evaluate(() => window.opens), [
    ["yomni.git.panel", "Turn changes", "file-resource"],
  ]);
  await mkdir("artifacts/desktop/turn-changes", { recursive: true });
  await page.screenshot({ path: "artifacts/desktop/turn-changes/single.png" });
  await page.evaluate(
    (files) =>
      window.showSummary([
        ...files,
        { path: "index.html", status: "added", added: 1, removed: 0 },
        {
          path: "README.md",
          status: "modified",
          added: 1,
          removed: 0,
          resource: "readme-resource",
        },
        { path: "styles.css", status: "modified", added: 1, removed: 0 },
      ]),
    single,
  );
  const rows = page.locator(".turn-changes-files .turn-changes-file");
  await expect(rows).toHaveCount(3);
  await page.mouse.move(0, 0);
  const multiCard = page.locator(".turn-changes");
  const header = multiCard.locator("header");
  await page.evaluate(() => document.activeElement?.blur());
  const multiIdle = await multiCard.evaluate(
    (node) => getComputedStyle(node).backgroundColor,
  );
  const headerIdle = await header.evaluate(
    (node) => getComputedStyle(node).backgroundColor,
  );
  const rowIdle = await rows
    .first()
    .evaluate((node) => getComputedStyle(node).backgroundColor);
  await header.hover();
  assert.notEqual(
    await header.evaluate((node) => getComputedStyle(node).backgroundColor),
    headerIdle,
  );
  await expect(multiCard).toHaveCSS("background-color", multiIdle);
  await expect(rows.first()).toHaveCSS("background-color", rowIdle);
  await rows.first().hover();
  await expect(rows.first()).not.toHaveCSS("background-color", rowIdle);
  await expect(header).toHaveCSS("background-color", headerIdle);
  await expect(multiCard).toHaveCSS("background-color", multiIdle);
  await page.getByRole("button", { name: "Show 1 more file" }).hover();
  await expect(header).toHaveCSS("background-color", headerIdle);
  await expect(multiCard).toHaveCSS("background-color", multiIdle);
  await page.mouse.move(0, 0);
  await expect(rows.first()).toHaveCSS("background-color", rowIdle);

  await rows.nth(2).click();
  assert.deepEqual(await page.evaluate(() => window.opens.at(-1)), [
    "yomni.git.panel",
    "Turn changes",
    "readme-resource",
  ]);
  await expect(page.locator(".turn-changes-icon")).toBeVisible();
  await page.getByRole("button", { name: "Show 1 more file" }).click();
  await expect(rows).toHaveCount(4);
  await page.getByRole("button", { name: "Collapse files" }).click();
  await expect(rows).toHaveCount(3);
  await page.screenshot({
    path: "artifacts/desktop/turn-changes/multiple.png",
  });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
    Object.entries({
      "--yomni-line": "#353535",
      "--yomni-ink": "#e7e7e7",
      "--yomni-muted": "#a0a0a0",
      "--yomni-page": "#1b1b1b",
      "--yomni-soft": "#292929",
    }).forEach(([key, value]) => document.body.style.setProperty(key, value));
    document.body.style.background = "#1b1b1b";
  });
  await page.screenshot({
    path: "artifacts/desktop/turn-changes/multiple-dark.png",
  });

  // Keep the browser wide: only the composer container changes.
  await page.setViewportSize({ width: 1200, height: 800 });
  for (const theme of ["light", "dark"]) {
    await page.evaluate((theme) => {
      document.documentElement.dataset.theme = theme;
      document.documentElement.style.colorScheme = theme;
      document.body.style.background = theme === "dark" ? "#1b1b1b" : "#faf9f6";
      document.body.style.setProperty(
        "--text-secondary",
        theme === "dark" ? "#aaa" : "#666",
      );
      window.showResponsive(theme);
    }, theme);
    for (const width of [800, 540, 400]) {
      await page
        .locator("#app")
        .evaluate((el, width) => (el.style.width = width + "px"), width);
      await expect(page.locator(".yomni-model-selector-name")).toHaveCSS(
        "display",
        width <= 460 ? "none" : "block",
      );
      await expect(
        page.locator(".yomni-model-selector-reasoning-label"),
      ).toHaveCSS("display", width <= 620 ? "none" : "block");
      await expect(
        page.locator(".approval-mode-menu summary > span"),
      ).toHaveCSS("display", width <= 620 ? "none" : "block");
      const overflow = await page
        .locator(".yomni-prompt-input-toolbar")
        .evaluate((el) => el.scrollWidth > el.clientWidth);
      assert.equal(overflow, false, "toolbar must fit its pane");
      await page
        .getByRole("button", { name: "Choose model and reasoning" })
        .click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.keyboard.press("Escape");
      await page.screenshot({
        path:
          "artifacts/desktop/turn-changes/responsive-" +
          theme +
          "-" +
          width +
          ".png",
      });
    }
    const trigger = page.getByRole("button", {
      name: "Choose model and reasoning",
    });
    await trigger.evaluate((el) => el.blur());
    await page.mouse.move(0, 0);
    await trigger.focus();
    await expect(page.getByRole("tooltip")).toContainText("GPT-6.1 Sol");
    await expect(page.getByRole("tooltip")).toHaveAttribute(
      "data-theme",
      theme,
    );
    await page.keyboard.press("Escape");
  }
  await page.evaluate(() => window.showShadow("dark"));
  await expect(page.locator(".yomni-model-selector-name")).toHaveCSS(
    "display",
    "none",
  );
  await page
    .getByRole("button", { name: "Choose model and reasoning" })
    .focus();
  await expect(page.getByRole("tooltip")).toContainText("GPT-6.1 Sol");
  await expect(page.getByRole("tooltip")).toHaveAttribute("data-theme", "dark");
  assert.equal(
    await page
      .getByRole("tooltip")
      .evaluate((el) => el.getRootNode() instanceof ShadowRoot),
    true,
  );
  console.log(
    "PASS: file actions, 800/540/400px container layouts, theme switching, model menus, keyboard tooltips and ShadowRoot portals",
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
