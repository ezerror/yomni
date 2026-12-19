import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";
const png = (await readFile("assets/yomni.png")).toString("base64");
const markdown =
  "图片已经就位（`assets/inline.png`），接下来创建[inline.ts](./assets/inline.ts)。\n\n![本地图片](assets/example.png)\n\n| 文件 |\n| --- |\n| `assets/table.png` [table.ts](./assets/table.ts) |\n\n![用户文件](file:///C:/data/output.png)\n\n普通路径 assets/plain.png\n\n[展示页](<C:/My Project/gallery.html>)，`npm run build`";
const source = `data:image/png;base64,${png}`;
const referenceCss = await readFile(
  "../../packages/ui/src/file-reference.css",
  "utf8",
);
const bundle = await build({
  stdin: {
    contents: `import React from 'react'; import {createRoot} from 'react-dom/client';
    import {MessageMarkdown} from '../../plugins/conversation-views/ui/features/chat/MessageMarkdown';
    import {PluginUiProvider} from '../../packages/ui-runtime/src/features/plugin-ui/PluginUiProvider';
    import {FileReference} from '@yomni/ui/files';
    import {UiProvider} from '@yomni/ui/provider';
    window.localRequests=[];
    window.imageSource='${source}';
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
        b.onLoad({ filter: /markdown\.worker\.ts$/ }, async ({ path }) => {
          const { outputFiles } = await build({
            entryPoints: [path],
            bundle: true,
            write: false,
            platform: "browser",
          });
          return {
            contents: `export default class extends Worker {
              constructor() {
                const url = URL.createObjectURL(new Blob([${JSON.stringify(outputFiles[0].text)}], { type: "text/javascript" }));
                super(url);
                URL.revokeObjectURL(url);
              }
            }`,
            loader: "js",
          };
        });
        b.onResolve({ filter: /^@yomni\/plugin-sdk\/application-clients$/ }, () => ({
          path: "clients", namespace: "fixture",
        }));
        b.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
          contents: `const filesystem = {
            withScope: ({ projectId, sessionId }) => ({
              readBytes: async ({ path }) => {
                window.localRequests.push([projectId, sessionId, path]);
                return { bytes: await (await fetch(window.imageSource)).arrayBuffer() };
              },
            }),
          };
          export const useApplicationServices = () => ({ filesystem });
          `,
          loader: "js",
        }));
        b.onResolve({ filter: /^@yomni\/ui-runtime$/ }, () => ({
          path: resolve("../../packages/ui-runtime/src/index.ts"),
        }));
        b.onLoad({ filter: /ui-runtime[\\/]src[\\/]index\.ts$/ }, () => ({
          contents: `export * from "./features/panels/PanelProvider";
            export * from "./features/panels/PreviewLink";
            export * from "./media/ImagePreview";
            export * from "./media/attachment-images";
            export * from "./media/workspace-image";
            export * from "./media/MermaidDiagram";`,
          resolveDir: resolve("../../packages/ui-runtime/src"),
          loader: "js",
        }));
        b.onLoad({ filter: /PanelProvider\.tsx$/ }, () => ({
          contents:
            "export const usePanelReader=()=>()=>({openFile:(path)=>{(window.openedFiles??=[]).push(path);return true;}});",
          loader: "js",
        }));
        b.onLoad({ filter: /PluginUiProvider\.tsx$/ }, () => ({
          contents:
            "const resolveWorkspace=async()=>({path:'C:/data'}); export const usePluginUi=()=>({actions:{resolveWorkspace},resolveProjectId:id=>id,projectId: 'project',sessionId:'00000000-0000-0000-0000-000000000001'}); export const PluginUiProvider=({children})=>children;",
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
  (await readFile("../../plugins/conversation-views/ui/features/chat/tool-cards.css", "utf8"));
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
    process.env.YOMNI_TEST_BROWSER ?? "chrome",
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
  await expect(page.locator("code")).toHaveText(["assets/inline.png", "assets/table.png", "npm run build"]);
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
  await page.getByRole("link", { name: "inline.ts", exact: true }).click();
  await page.getByRole("link", { name: "table.ts", exact: true }).focus();
  await page.keyboard.press("Enter");
  assert.deepEqual(await page.evaluate(() => window.openedFiles), [
    "./assets/inline.ts",
    "./assets/table.ts",
  ]);
  assert.deepEqual(
    await page.evaluate(() => [
      ...new Set(window.localRequests.map((x) => x[2])),
    ]),
    ["assets/example.png", "C:/data/output.png"],
  );
  assert.ok(await page.evaluate(() => window.localRequests.every(
    ([project, session]) => project === "project" && session === "00000000-0000-0000-0000-000000000001",
  )));
  await page.getByRole("button", { name: "本地图片", exact: true }).click();
  assert.equal(
    await page.getByRole("dialog").evaluate((el) => el.matches(":modal")),
    true,
  );
  // Keyboard focus on the close button can show its tooltip. Dismiss
  // that layer first and verify the dialog is still active.
  if (await page.getByRole("tooltip").count()) {
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await expect(page.getByRole("dialog")).toBeVisible();
  }
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.getByRole("button", { name: "本地图片", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("button", { name: "attachments.closeImage", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  assert.deepEqual(errors, []);
  await page.addStyleTag({
    content:
      "body{font:14px/1.7 system-ui;margin:24px;color:#242831;background:#fafafa}a.yomni-file-reference{color:inherit}",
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
