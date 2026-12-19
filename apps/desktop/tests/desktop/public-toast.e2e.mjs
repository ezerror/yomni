import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { createServer } from "node:http";
import assert from "node:assert/strict";

const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
import {mountPublicInteractions} from "./../../packages/plugin-sdk/src/public-interaction-view";
let changed;
let items=[];
window.present=()=>{items=[{id:"one",kind:"toast",text:"Copied"},{id:"two",kind:"toast",text:"Other"}];changed();};
window.responses=[];
mountPublicInteractions({list:async()=>items,respond:async(id,value)=>{window.responses.push({id,value});items=items.filter(item=>item.id!==id);changed();},action:async()=>{},onChanged:listener=>{changed=listener;return()=>{};}});
`,
  },
  bundle: true,
  format: "esm",
  write: false,
});
const server = createServer((req, res) => {
  res.setHeader(
    "Content-Type",
    req.url === "/" ? "text/html" : "text/javascript",
  );
  res.end(
    req.url === "/"
      ? '<script type="module" src="/app.js"></script>'
      : bundle.outputFiles[0].contents,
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
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const presenter = page.locator("[data-yomni-interactions]");
  await expect(presenter.locator("[aria-live=polite]")).toBeAttached();
  await expect(presenter.locator("style")).toHaveCount(0);
  expect(await page.evaluate(async () => {
    window.present();
    await new Promise(requestAnimationFrame);
    const toast = document.querySelector(".yomni-toast-wrap");
    return !!toast?.offsetHeight && getComputedStyle(toast).position === "relative";
  })).toBe(true);
  // Plugin styles share this root and can include generic button hover rules.
  await page.addStyleTag({
    content:
      "button:hover:not(:disabled){background:transparent;color:inherit}",
  });
  const close = page.getByRole("button", { name: "关闭提示" }).first();
  await expect(close).toHaveCSS("opacity", "0");
  const wrapper = page.locator(".yomni-toast-wrap").first();
  const box = await wrapper.boundingBox();
  // The padded area outside the toast body must also reveal the button.
  await page.mouse.move(box.x + box.width - 2, box.y + 2);
  await expect(close).toHaveCSS("opacity", "1");
  const normalBackground = await close.evaluate(
    (node) => getComputedStyle(node).backgroundColor,
  );
  const normalColor = await close.evaluate(
    (node) => getComputedStyle(node).color,
  );
  await close.hover();
  await expect(close).toHaveCSS("opacity", "1");
  await expect(close).toHaveCSS("background-color", normalBackground);
  await expect(close).toHaveCSS("color", normalColor);
  assert.notEqual(normalBackground, "rgba(0, 0, 0, 0)");
  await page.mouse.move(0, 0);
  await expect(close).toHaveCSS("opacity", "0");
  await close.focus();
  await expect(close).toHaveCSS("opacity", "1");
  await page.keyboard.press("Enter");
  await expect(page.locator('[data-kind="toast"]')).toHaveCount(1);
  assert.deepEqual(await page.evaluate(() => window.responses), [
    { id: "one", value: null },
  ]);
  await expect(page.getByText("Other", { exact: true })).toBeVisible();
  console.log(
    "PASS: toast close reveals on proximity and keyboard focus, and closes only the selected toast",
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
