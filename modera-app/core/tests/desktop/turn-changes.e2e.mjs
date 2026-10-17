import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { resolve } from "node:path";
import { createServer } from "node:http";
import { mkdir } from "node:fs/promises";
import assert from "node:assert/strict";
const bundle = await build({
  alias: {
    react: resolve("node_modules/react"),
    "react-dom": resolve("node_modules/react-dom"),
  },
  stdin: {
    resolveDir: process.cwd(),
    contents: `
import React from "react";
import {createRoot} from "react-dom/client";
import {TurnChanges} from "./core/apps/desktop/src/renderer/src/features/chat/TurnChanges";
window.opens=[];
const root=createRoot(document.getElementById("app"));let key=0;
window.showSummary=files=>root.render(React.createElement(TurnChanges,{key:++key,summary:{owner:"pal.git",panelId:"pal.git.panel",resource:"turn-resource",runId:"run",files,added:3,removed:1}}));
window.ready=true;
`,
  },
  bundle: true,
  format: "esm",
  outfile: "harness.js",
  write: false,
  plugins: [
    {
      name: "test-host-context",
      setup(b) {
        b.onResolve(
          {
            filter:
              /^@modera\/ui$|^react-i18next$|PanelProvider$|PluginUiProvider$/,
          },
          (args) => ({ path: args.path, namespace: "test-host" }),
        );
        b.onLoad({ filter: /.*/, namespace: "test-host" }, (args) => ({
          contents:
            args.path === "@modera/ui"
              ? "export const Tooltip=({children})=>children;"
              : args.path === "react-i18next"
                ? 'export const useTranslation=()=>({i18n:{language:"en"}});'
                : args.path.endsWith("PluginUiProvider")
                  ? 'export const usePluginUi=()=>({descriptors:[{id:"pal.git.panel",owner:"pal.git",slot:"panel"}]});'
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
      ? '<link rel="stylesheet" href="/harness.css"><style>body{font:14px system-ui;padding:30px;--mu-line:#ddd;--mu-ink:#242831;--mu-muted:#747b87;--mu-card:#fff;--mu-page:#fff;--mu-control:#fafafa;--mu-soft:#eee}#app{max-width:760px}</style><div id="app"></div><script type="module" src="/harness.js"></script>'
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
    ...(process.env.PAL_TEST_BROWSER
      ? { executablePath: process.env.PAL_TEST_BROWSER }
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
  await expect(page.locator(".turn-changes-files")).toHaveCount(0);
  await expect(page.locator(".turn-changes-hover")).toHaveCSS(
    "visibility",
    "hidden",
  );
  await title.hover();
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
    ["pal.git.panel", "Turn changes", "file-resource"],
  ]);
  await mkdir("artifacts/desktop/turn-changes", { recursive: true });
  await page.screenshot({ path: "artifacts/desktop/turn-changes/single.png" });
  await page.evaluate(
    (files) =>
      window.showSummary([
        ...files,
        { path: "src/other.ts", status: "added", added: 1, removed: 0 },
      ]),
    single,
  );
  const toggle = page.getByRole("button", { name: "Toggle files" });
  await expect(page.locator(".turn-changes-files > button")).toHaveCount(2);
  await toggle.click();
  await expect(page.locator(".turn-changes-files")).toHaveCount(0);
  await toggle.click();
  await expect(page.locator(".turn-changes-files > button")).toHaveCount(2);
  await page.screenshot({
    path: "artifacts/desktop/turn-changes/multiple.png",
  });
  console.log(
    "PASS: single summary deduplicates, reveals review on hover/focus, opens its resource, and multiple files collapse",
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
