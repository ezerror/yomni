import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMZkAAAAASUVORK5CYII=";
const path = "generated-images/00000000-0000-0000-0000-000000000000/image.png";
const bundle = await build({
  stdin: {
    contents: `
    import React from 'react'; import { createRoot } from 'react-dom/client';
    import i18n from 'i18next'; import { initReactI18next } from 'react-i18next';
    import { ConversationMessages } from './core/apps/desktop/src/renderer/src/features/chat/ConversationMessages';
    i18n.use(initReactI18next).init({ lng: 'zh-CN', resources: { 'zh-CN': { core: {} } }, initImmediate: false });
    const root = createRoot(document.getElementById('root'));
    const user = { id: 'u', role: 'user', content: '生成一个小狗头像', createdAt: '' };
    const call = { id: 'image-call', name: 'image_generate', input: { prompt: '一只可爱的小狗', size: '1024x1024' } };
    const step = { id: 'a', role: 'assistant', content: '', createdAt: '', toolCalls: [call] };
    const result = { id: 't', role: 'tool', toolCallId: call.id, createdAt: '', content: JSON.stringify({kind:'generated-image',path:'${path}'}), images:[{mimeType:'image/png',data:'${png}'}] };
    window.renderImages = (state='generating', name='image_generate') => {
      const running = state === 'generating';
      const tool = state === 'error' ? {...result, content:'CODEX_IMAGE_USAGE_LIMIT', outcome:'failed', images:[]} : result;
      const messages = [user, {...step, toolCalls:[{...call,name}]}];
      if (state === 'complete' || state === 'error') messages.push(tool, {id:'final',role:'assistant',content:'图片生成结果',createdAt:''});
      root.render(React.createElement(ConversationMessages, { messages, running }));
    };
    window.renderImages();
  `,
    resolveDir: process.cwd(),
    loader: "tsx",
  },
  bundle: true,
  platform: "browser",
  jsx: "automatic",
  write: false,
  outdir: "artifacts/conversation-images/bundle",
  loader: {
    ".svg": "dataurl",
    ".woff2": "dataurl",
    ".woff": "dataurl",
    ".ttf": "dataurl",
  },
  alias: {
    react: resolve("node_modules/react"),
    "react-dom": resolve("node_modules/react-dom"),
  },
  define: { "process.env.NODE_ENV": '"production"' },
});
const javascript = bundle.outputFiles.find((file) =>
  file.path.endsWith(".js"),
).text;
const css =
  bundle.outputFiles
    .filter((file) => file.path.endsWith(".css"))
    .map((file) => file.text)
    .join("\n") + (await readFile("../modera-ui/src/chat.css", "utf8"));
const server = createServer((request, response) => {
  response.setHeader(
    "Content-Type",
    request.url === "/app.js" ? "text/javascript" : "text/html; charset=utf-8",
  );
  response.end(
    request.url === "/app.js"
      ? javascript
      : `<style>:root {--mu-card:white;--mu-page:white;--mu-line:#e4e4e7;--mu-ink:#25262b;--mu-muted:#7a818d;--mu-soft:#eef0f4} body {font-family:Arial; margin:24px} #root {max-width:720px;margin:auto} ${css}</style><div id="root"></div><script src="/app.js"></script>`,
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const browser = await chromium.launch({ headless: true, channel: "chrome" });
try {
  const page = await browser.newPage({
    viewport: { width: 1000, height: 1000 },
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const frame = page.locator(
    '.conversation-image-result [data-slot="image-generation"]',
  );
  await expect(frame).toHaveAttribute("data-state", "generating");
  await expect(frame).toBeVisible();
  await expect(frame.locator("canvas")).toBeVisible();
  assert.equal(
    await frame.evaluate(
      (el) => !!el.closest(".mu-agent-activity, .tool-timeline"),
    ),
    false,
  );
  await mkdir("artifacts/desktop/images", { recursive: true });
  await page.screenshot({
    path: "artifacts/desktop/images/conversation-image-waiting.png",
  });
  await page.evaluate(() => window.renderImages("complete"));
  await expect(frame).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "放大生成图片" }),
  ).toBeVisible();
  assert.equal(
    await page
      .locator(".conversation-image-result img")
      .evaluate((el) => el.naturalWidth),
    1,
  );
  await page.getByRole("button", { name: "放大生成图片" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("button", { name: "关闭 / Close", exact: true }).click();
  await page.screenshot({
    path: "artifacts/desktop/images/conversation-image-complete.png",
  });
  await page.evaluate(() =>
    window.renderImages("complete", "cli.imageGeneration"),
  );
  await expect(
    page.getByRole("button", { name: "放大生成图片" }),
  ).toBeVisible();
  await page.evaluate(() => window.renderImages("error"));
  await expect(frame).toHaveAttribute("data-state", "error");
  await expect(page.locator(".image-generation-error")).toHaveCount(0);
  await expect(page.locator(".image-generation-media")).toHaveCount(0);
  await expect(page.locator(".conversation-image-result img")).toHaveCount(0);
  await page.evaluate(() => window.renderImages("interrupted"));
  await expect(frame).toHaveAttribute("data-state", "interrupted");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => window.renderImages("generating"));
  await expect(frame).toHaveAttribute("aria-busy", "true");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate(() => {
    document.documentElement.style.setProperty("--mu-soft", "#252a31");
    document.documentElement.style.setProperty("--mu-muted", "#9aa1ad");
  });
  assert.equal(
    await frame
      .locator(".image-generation-media")
      .evaluate((el) => getComputedStyle(el).backgroundColor),
    "rgb(37, 42, 49)",
  );
  await page.screenshot({
    path: "artifacts/desktop/images/conversation-image-waiting-dark.png",
  });
  await page.setViewportSize({ width: 390, height: 900 });
  await expect(frame).toBeVisible();
  assert.ok((await frame.boundingBox()).width <= 390);
  assert.deepEqual(errors, []);
  console.log(
    "Conversation image UI passed: real transcript, waiting dither, inline image outside collapsed tool details, native CLI results, preview, errors, interruption, reduced motion and mobile width.",
  );
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
}
