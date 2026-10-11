import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { createServer } from "node:http";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";

// Component interaction test with a fixed image; never calls a paid provider.
const png = (await readFile("core/assets/modera.png")).toString("base64");
const artifact =
  "generated-images/00000000-0000-0000-0000-000000000000/image.png";
const bundle = await build({
  stdin: {
    contents: `import React from 'react'; import { createRoot } from 'react-dom/client'; import { GeneratedImage } from './core/apps/desktop/src/renderer/src/features/chat/GeneratedImage'; document.addEventListener('modera:image-edit', event => { window.editReference = event.detail.path; }); createRoot(document.getElementById('root')).render(React.createElement(GeneratedImage, { image: { mimeType: 'image/png', data: '${png}' }, path: '${artifact}', zh: true }));`,
    resolveDir: process.cwd(),
    loader: "tsx",
  },
  bundle: true,
  write: false,
  platform: "browser",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
});
const css = await readFile(
  "core/apps/desktop/src/renderer/src/features/chat/tool-cards.css",
  "utf8",
);
const server = createServer((request, response) => {
  response.setHeader(
    "Content-Type",
    request.url === "/app.js" ? "text/javascript" : "text/html",
  );
  response.end(
    request.url === "/app.js"
      ? bundle.outputFiles[0].text
      : `<style>${css}</style><div id="root"></div><script src="/app.js"></script>`,
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
let browser;
try {
  browser = await chromium.launch({
    headless: true,
    channel: process.env.MODERA_TEST_BROWSER ?? "chrome",
  });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await expect(page.locator("figcaption")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "保存图片" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "再次编辑" })).toHaveCount(0);
  await page.getByRole("button", { name: "放大生成图片" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("button", { name: "关闭" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "放大生成图片" }).click();
  assert.equal(
    await page.getByRole("dialog").evaluate((el) => el.matches(":modal")),
    true,
  );
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "放大生成图片" }),
  ).toBeFocused();
  await page.reload();
  await expect(
    page.getByRole("button", { name: "放大生成图片" }),
  ).toBeVisible();
  await page.setViewportSize({ width: 390, height: 850 });
  const bounds = await page
    .locator(".generated-image .tool-image")
    .boundingBox();
  const button = await page
    .getByRole("button", { name: "放大生成图片" })
    .boundingBox();
  assert.equal(bounds.width, button.width);
  assert.ok(bounds.x + bounds.width <= 390);
  assert.deepEqual(errors, []);
  await mkdir("artifacts/desktop/images", { recursive: true });
  await page.screenshot({
    path: resolve("artifacts/desktop/images/generated-image.png"),
  });
  console.log(
    "Generated image UI passed: minimal result, top-layer preview, close, Escape, focus restoration, reopen.",
  );
} finally {
  await browser?.close();
  await new Promise((done) => server.close(done));
}
