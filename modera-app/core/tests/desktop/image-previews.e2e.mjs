import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";
const png = (await readFile("core/assets/modera.png")).toString("base64");
const markdown =
  "![本地图片](assets/example.png)\n\n| 文件 |\n| --- |\n| `assets/table.png` |\n\n![用户文件](file:///C:/data/output.png)";
const source = `data:image/png;base64,${png}`;
const bundle = await build({
  stdin: {
    contents: `import React from 'react'; import {createRoot} from 'react-dom/client';
    import {MessageMarkdown} from './core/apps/desktop/src/renderer/src/features/chat/MessageMarkdown';
    import {PluginUiProvider} from './core/apps/desktop/src/renderer/src/features/plugin-ui/PluginUiProvider';
    window.localRequests=[];
    window.modera={attachments:{localImage:async (...args)=>{window.localRequests.push(args);return '${source}';}}, plugins:{uiList:async()=>[],list:async()=>({plugins:[]}),onUiChanged:()=>()=>{}},runs:{onEvent:()=>()=>{}}};
    createRoot(document.getElementById('root')).render(React.createElement(PluginUiProvider,{projectId:'project',sessionId:'00000000-0000-0000-0000-000000000001',openConversation:async()=>false},React.createElement(MessageMarkdown,{content:${JSON.stringify(markdown)}})));`,
    resolveDir: process.cwd(),
    loader: "tsx",
  },
  bundle: true,
  write: false,
  jsx: "automatic",
  platform: "browser",
  define: { "process.env.NODE_ENV": '"production"' },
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
    const match =
      /^\/(git|file-manager)\/(index\.(html|js|css)|style\.css|RenderedPreview\.js)$/.exec(
        req.url ?? "",
      );
    if (!match) {
      res.statusCode = 404;
      res.end();
      return;
    }
    res.setHeader(
      "Content-Type",
      match[2].endsWith(".js")
        ? "text/javascript"
        : match[2].endsWith(".css")
          ? "text/css"
          : "text/html",
    );
    res.end(
      await readFile(bundledPluginPath(`${match[1]}/dist/ui/${match[2]}`)),
    );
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
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(
    ({ source }) => {
      document.addEventListener("DOMContentLoaded", () => {
        const style = document.createElement("style");
        style.textContent =
          ":root {--mu-page:#fafafa;--mu-card:#f5f5f5;--mu-ink:#242831;--mu-muted:#747b87;--mu-line:#e3e6eb;--mu-soft:#f0f3f7} @media(prefers-color-scheme:dark) {:root {--mu-page:#17191d;--mu-card:#22252a;--mu-ink:#e7e8eb;--mu-muted:#9aa1ad;--mu-line:#343941;--mu-soft:#252a31}}";
        document.head.append(style);
      });
      const file = {
        path: "picture.png",
        content: "",
        version: "1",
        size: 68,
        imageSource: source,
      };
      const change = {
        path: "picture.png",
        status: "modified",
        added: 0,
        removed: 0,
        unavailable: "binary",
        beforeImage: source,
        afterImage: source,
      };
      window.moderaPlugin = {
        snapshot: async () => ({
          locale: "zh-CN",
          theme: { mode: "dark" },
          view: {
            title: "Preview",
            data: location.pathname.includes("file-manager")
              ? {
                  rootName: "workspace",
                  rootEntries: [
                    {
                      name: "picture.png",
                      path: "picture.png",
                      kind: "file",
                      size: 68,
                    },
                  ],
                  resourceFile: file,
                }
              : {
                  mode: "turn",
                  files: [change],
                  selected: change,
                  overview: [change],
                  added: 0,
                  removed: 0,
                },
          },
        }),
        onChanged: () => () => {},
        onThemeChanged: () => () => {},
        ready: async () => {},
        action: async () => {},
        openFile: async () => {},
      };
    },
    { source },
  );
  const url = `http://127.0.0.1:${server.address().port}`;
  await page.goto(url + "/chat");
  await expect(page.locator(".message-inline-image img")).toHaveCount(2);
  await expect(page.locator("code")).toHaveText("assets/table.png");
  assert.deepEqual(
    await page.evaluate(() => window.localRequests.map((x) => x[2])),
    ["assets/example.png", "C:/data/output.png"],
  );
  await page.getByRole("button", { name: "本地图片", exact: true }).click();
  assert.equal(
    await page.getByRole("dialog").evaluate((el) => el.matches(":modal")),
    true,
  );
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.goto(url + "/file-manager/index.html");
  await expect(page.locator(".file-image-preview img")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "保存", exact: true }),
  ).toBeDisabled();
  await page.goto(url + "/git/index.html");
  await expect(page.locator(".review-image-preview img")).toHaveCount(2);
  await expect(
    page.getByText("二进制文件已变更，无法显示文本差异。"),
  ).toHaveCount(0);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 390, height: 850 });
  await expect(page.locator(".review-image-preview img").last()).toBeVisible();
  await mkdir("artifacts/desktop/images", { recursive: true });
  await page.screenshot({
    path: resolve("artifacts/desktop/images/review-image-preview.png"),
  });
  assert.deepEqual(errors, []);
  console.log(
    "Image previews passed: local Markdown, table paths, file URLs, modal keyboard behavior, file browser and before/after review images.",
  );
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
}
