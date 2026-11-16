import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";

// Real generic image components; fixed bytes and a scoped IPC fixture, no paid calls.
const png = (await readFile("assets/yomni.png")).toString("base64");
const artifact =
  "C:/fixture/plugin-storage/example.artifacts/artifacts/2026/10/27/session/resources/id/image.png";
const bundle = await build({
  stdin: {
    contents: `
      import React from 'react'; import {createRoot} from 'react-dom/client';
      import {MarkdownImage} from './src/renderer/src/features/chat/MarkdownImage';
      import {ToolCard} from './src/renderer/src/features/chat/ToolCard';
      import './src/renderer/src/features/chat/tool-cards.css';
      window.reads=0; window.yomni={attachments:{localImage:async(project,session,path)=>{
        window.reads++; window.bound={project,session,path}; return 'data:image/png;base64,${png}';
      }}};
      const root=createRoot(document.getElementById('root'));
      window.renderImage=()=>root.render(React.createElement(MarkdownImage,{src:'${artifact}',alt:'资源图片'}));
      window.renderTool=(name,state='done')=>root.render(React.createElement(ToolCard,{
        call:{id:'tool',name,input:{}},state,zh:true,open:true,onToggle:()=>{},
        message:state==='running'?undefined:{id:'result',role:'tool',createdAt:'',
          content:state==='failed'?'Resource provider failed':'{}',outcome:state==='failed'?'failed':'completed',
          images:state==='failed'?[]:[{mimeType:'image/png',data:'${png}'}]}
      })); window.renderImage();`,
    resolveDir: process.cwd(),
    loader: "tsx",
  },
  plugins: [
    {
      name: "fixture-context",
      setup(build) {
        build.onResolve({ filter: /PluginUiProvider$/ }, () => ({
          path: "context",
          namespace: "fixture",
        }));
        build.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
          contents:
            'export const usePluginUi=()=>({projectId:"project",sessionId:"session"});',
          loader: "js",
        }));
      },
    },
  ],
  bundle: true,
  write: false,
  platform: "browser",
  jsx: "automatic",
  outdir: "artifacts/resource-images",
  loader: {
    ".svg": "dataurl",
    ".webp": "dataurl",
    ".png": "dataurl",
    ".woff2": "dataurl",
    ".woff": "dataurl",
    ".ttf": "dataurl",
  },
  alias: {
    react: resolve("../../node_modules/react"),
    "react-dom": resolve("../../node_modules/react-dom"),
  },
  define: { "process.env.NODE_ENV": '"production"' },
});
const javascript = bundle.outputFiles.find((f) => f.path.endsWith(".js")).text;
const css = bundle.outputFiles
  .filter((f) => f.path.endsWith(".css"))
  .map((f) => f.text)
  .join("\n");
const server = createServer((request, response) => {
  response.setHeader(
    "Content-Type",
    request.url === "/app.js" ? "text/javascript" : "text/html; charset=utf-8",
  );
  response.end(
    request.url === "/app.js"
      ? javascript
      : `<style>${css} .message-inline-image img{max-width:100%;max-height:560px}.chat-image-trigger{max-width:100%;padding:0}body{margin:16px}</style><div id="root"></div><script src="/app.js"></script>`,
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
let browser;
try {
  browser = await chromium.launch({
    headless: true,
    channel:
      process.env.YOMNI_TEST_BROWSER ??
      process.env.YOMNI_TEST_BROWSER ??
      "chrome",
  });
  const page = await browser.newPage({
    viewport: { width: 1000, height: 900 },
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const trigger = page.getByRole("button", { name: "资源图片", exact: true });
  await expect(trigger).toBeVisible();
  assert.deepEqual(await page.evaluate(() => window.bound), {
    project: "project",
    session: "session",
    path: artifact,
  });
  await page.evaluate(() => window.renderImage());
  assert.equal(await page.evaluate(() => window.reads), 1);
  await trigger.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  assert.equal(
    await page.getByRole("dialog").evaluate((el) => el.matches(":modal")),
    true,
  );
  await page.getByRole("button", { name: "关闭 / Close" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await trigger.click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await page.reload();
  await expect(trigger).toBeVisible();
  await page.setViewportSize({ width: 390, height: 850 });
  const bounds = await trigger.boundingBox();
  assert.ok(bounds.x + bounds.width <= 390);
  for (const name of [
    "example_tool",
    "image_generate",
    "cli.imageGeneration",
  ]) {
    await page.evaluate((name) => window.renderTool(name), name);
    await expect(page.locator(".tool-image")).toBeVisible();
    assert.ok(
      (await page
        .locator(".tool-image")
        .evaluate((image) => image.naturalWidth)) > 0,
    );
  }
  await page.evaluate(() => window.renderTool("example_tool", "failed"));
  await expect(page.locator(".tool-image")).toHaveCount(0);
  await expect(page.getByRole("alert")).toContainText(
    "Resource provider failed",
  );
  assert.deepEqual(errors, []);
  console.log(
    "Resource images passed: scoped IPC, stable rerenders, reload, modal preview, Escape, focus, mobile width and tool-name-independent image/error rendering.",
  );
} finally {
  await browser?.close();
  await new Promise((done) => server.close(done));
}
