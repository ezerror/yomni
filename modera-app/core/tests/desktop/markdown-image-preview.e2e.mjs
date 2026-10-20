import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";
const png = (await readFile("core/assets/modera.png")).toString("base64");
const markdown =
  "图片已经就位（`assets/inline.png`），接下来创建展示页。\n\n![本地图片](assets/example.png)\n\n| 文件 |\n| --- |\n| `assets/table.png` |\n\n![用户文件](file:///C:/data/output.png)\n\n普通路径 assets/plain.png";
const source = `data:image/png;base64,${png}`;
const bundle = await build({
  stdin: {
    contents: `import React from 'react'; import {createRoot} from 'react-dom/client';
    import {MessageMarkdown} from './core/apps/desktop/src/renderer/src/features/chat/MessageMarkdown';
    import {PluginUiProvider} from './core/apps/desktop/src/renderer/src/features/plugin-ui/PluginUiProvider';
    window.localRequests=[];
    window.modera={attachments:{localImage:async (...args)=>{window.localRequests.push(args);return '${source}';}}, plugins:{uiList:async()=>[],list:async()=>({plugins:[]}),onUiChanged:()=>()=>{}},runs:{onEvent:()=>()=>{}}};
    createRoot(document.getElementById('root')).render(React.createElement(React.StrictMode,null,React.createElement(PluginUiProvider,{projectId:'project',sessionId:'00000000-0000-0000-0000-000000000001',openConversation:async()=>false},React.createElement(MessageMarkdown,{content:${JSON.stringify(markdown)}}))));`,
    resolveDir: process.cwd(),
    loader: "tsx",
  },
  plugins: [
    {
      name: "context",
      setup(b) {
        b.onLoad({ filter: /PanelProvider\.tsx$/ }, () => ({
          contents:
            "export const usePanels=()=>({openFile:(path)=>{(window.openedFiles??=[]).push(path);return true;}});",
          loader: "js",
        }));
        b.onLoad({ filter: /PluginUiProvider\.tsx$/ }, () => ({
          contents:
            "export const usePluginUi=()=>({projectId: 'project',sessionId:'00000000-0000-0000-0000-000000000001'}); export const PluginUiProvider=({children})=>children;",
          loader: "js",
        }));
      },
    },
  ],
  alias: {
    react: resolve("node_modules/react"),
    "react-dom": resolve("node_modules/react-dom"),
  },
  bundle: true,
  loader: { ".css": "empty", ".webp": "dataurl" },
  write: false,
  jsx: "automatic",
  platform: "browser",
  define: { "process.env.NODE_ENV": '"development"' },
});
const css = await readFile(
  "core/apps/desktop/src/renderer/src/features/chat/tool-cards.css",
  "utf8",
);
const server = createServer(async (req, res) => {
  try {
    if (req.url === "/chat.js") {
      res.setHeader("Content-Type", "text/javascript");
      res.end(bundle.outputFiles[0].text);
      return;
    }
    if (req.url === "/chat") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(
        `<style>${css}</style><div id="root"></div><script src="/chat.js"></script>`,
      );
      return;
    }
    res.statusCode = 404;
    res.end();
  } catch (e) {
    res.statusCode = 500;
    res.end(String(e));
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const browser = await chromium.launch({
  headless: true,
  channel: process.env.MODERA_TEST_BROWSER ?? "chrome",
});
try {
  const page = await browser.newPage({
    viewport: { width: 1200, height: 850 },
  });
  const errors = [];
  page.on("pageerror", (e) => (errors.push(e.message), console.error(e.stack)));
  const url = `http://127.0.0.1:${server.address().port}`;
  await page.goto(url + "/chat");
  await expect(page.locator(".message-inline-image img")).toHaveCount(2);
  await expect(page.locator("code")).toHaveText([
    "assets/inline.png",
    "assets/table.png",
  ]);
  await page
    .getByRole("link", { name: "assets/inline.png", exact: true })
    .click();
  await page
    .getByRole("link", { name: "assets/table.png", exact: true })
    .focus();
  await page.keyboard.press("Enter");
  assert.deepEqual(await page.evaluate(() => window.openedFiles), [
    "./assets/inline.png",
    "./assets/table.png",
  ]);
  assert.deepEqual(
    await page.evaluate(() => [
      ...new Set(window.localRequests.map((x) => x[2])),
    ]),
    ["assets/example.png", "C:/data/output.png"],
  );
  await page.getByRole("button", { name: "本地图片", exact: true }).click();
  assert.equal(
    await page.getByRole("dialog").evaluate((el) => el.matches(":modal")),
    true,
  );
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.getByRole("button", { name: "本地图片", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("button", { name: "关闭 / Close", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  assert.deepEqual(errors, []);
  console.log(
    "Markdown image preview opens in StrictMode and closes with Escape.",
  );
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
}
