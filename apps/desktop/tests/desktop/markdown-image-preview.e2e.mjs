import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";
const png = (await readFile("assets/yomni.png")).toString("base64");
const markdown =
  "图片已经就位（`assets/inline.png`），接下来创建展示页。\n\n![本地图片](assets/example.png)\n\n| 文件 |\n| --- |\n| `assets/table.png` |\n\n![用户文件](file:///C:/data/output.png)\n\n普通路径 assets/plain.png\n\n[展示页](<C:/My Project/gallery.html>)，`npm run build`";
const source = `data:image/png;base64,${png}`;
const referenceCss = await readFile(
  "../../packages/ui/src/file-reference.css",
  "utf8",
);
const bundle = await build({
  stdin: {
    contents: `import React from 'react'; import {createRoot} from 'react-dom/client';
    import {MessageMarkdown} from './src/renderer/src/features/chat/MessageMarkdown';
    import {PluginUiProvider} from './src/renderer/src/features/plugin-ui/PluginUiProvider';
    import {FileReference} from '@yomni/ui/files';
    import {UiProvider} from '@yomni/ui/provider';
    window.localRequests=[];
    window.pal={attachments:{localImage:async (...args)=>{window.localRequests.push(args);return '${source}';}}, plugins:{uiList:async()=>[],list:async()=>({plugins:[]}),onUiChanged:()=>()=>{}},runs:{onEvent:()=>()=>{}}};
    createRoot(document.getElementById('root')).render(React.createElement(React.StrictMode,null,React.createElement(PluginUiProvider,{projectId:'project',sessionId:'00000000-0000-0000-0000-000000000001',openConversation:async()=>false},React.createElement(MessageMarkdown,{content:${JSON.stringify(markdown)}}))));
    const shadow=document.body.appendChild(document.createElement('div')).attachShadow({mode:'open'});
    const style=document.createElement('style');style.textContent=${JSON.stringify(referenceCss)};shadow.appendChild(style);
    const mount=shadow.appendChild(document.createElement('div'));
    const shadowRoot=createRoot(mount);
    window.setReferenceTheme=(theme)=>shadowRoot.render(React.createElement(UiProvider,{theme,density:'compact'},React.createElement(FileReference,{path:'C:/files/shadow.ts',onOpen:()=>{}},'隔离文件')));
    window.setReferenceTheme('light');`,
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
    react: resolve("../../node_modules/react"),
    "react-dom": resolve("../../node_modules/react-dom"),
  },
  bundle: true,
  loader: { ".css": "empty", ".webp": "dataurl" },
  write: false,
  jsx: "automatic",
  platform: "browser",
  define: { "process.env.NODE_ENV": '"development"' },
});
const css =
  (await readFile("../../packages/ui/src/file-reference.css", "utf8")) +
  (await readFile("src/renderer/src/features/chat/tool-cards.css", "utf8"));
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
  channel:
    process.env.YOMNI_TEST_BROWSER ?? process.env.PAL_TEST_BROWSER ?? "chrome",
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
  await expect(page.locator("code")).toHaveText("npm run build");
  await page.getByRole("link", { name: "展示页", exact: true }).hover();
  await expect(page.getByRole("tooltip")).toHaveText(
    "C:/My Project/gallery.html",
  );
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "隔离文件", exact: true }).hover();
  await expect(page.getByRole("tooltip")).toHaveText("C:/files/shadow.ts");
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.setReferenceTheme("dark"));
  await page.getByRole("link", { name: "隔离文件", exact: true }).focus();
  await expect(page.getByRole("tooltip")).toHaveText("C:/files/shadow.ts");
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "inline.png", exact: true }).click();
  await page.getByRole("link", { name: "table.png", exact: true }).focus();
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
  await page.addStyleTag({
    content:
      "body{font:14px/1.7 system-ui;margin:24px;color:#242831;background:#fafafa}a.mu-file-reference{color:inherit}",
  });
  await mkdir("artifacts/desktop/file-references", { recursive: true });
  await page.screenshot({
    path: resolve("artifacts/desktop/file-references/light.png"),
  });
  await page.addStyleTag({
    content: "body{color:#e7e8eb;background:#17191d;color-scheme:dark}",
  });
  await page.screenshot({
    path: resolve("artifacts/desktop/file-references/dark.png"),
  });
  console.log(
    "Markdown image preview opens in StrictMode and closes with Escape.",
  );
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
}
