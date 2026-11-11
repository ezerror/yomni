import { bundledPluginPath } from "./bundled-plugins.mjs";
import { chromium, expect } from "@playwright/test";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve, extname, relative } from "node:path";

const root = bundledPluginPath("browser/dist/ui");
const server = createServer(async (req, res) => {
  const path = resolve(root, "." + (req.url === "/" ? "/index.html" : req.url));
  if (relative(root, path).startsWith("..")) {
    res.writeHead(403).end();
    return;
  }
  try {
    res.setHeader(
      "Content-Type",
      { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" }[
        extname(path)
      ] ?? "text/plain",
    );
    res.end(await readFile(path));
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const browser = await chromium.launch({
  headless: true,
  channel:
    process.env.YOMNI_TEST_BROWSER ?? process.env.PAL_TEST_BROWSER ?? "chrome",
});
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    window.calls = [];
    window.palPlugin = {
      snapshot: async () => ({
        locale: "zh-CN",
        view: { data: { bookmarks: [] } },
      }),
      onChanged: () => {},
      action: async () => ({}),
      openPanel: async () => {},
      webPreview: {
        onChanged: (callback) => {
          window.changed = callback;
        },
        layout: async () => {},
        command: async (value) => {
          window.calls.push(value.type);
          return {
            url: "",
            loading: false,
            canGoBack: true,
            canGoForward: true,
          };
        },
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await expect(page.locator("#reload")).toHaveAttribute("aria-label", "刷新");
  await expect(page.locator("[title]")).toHaveCount(0);
  for (const [scheme, background] of [
    ["light", "rgb(24, 24, 24)"],
    ["dark", "rgb(244, 244, 244)"],
  ]) {
    await page.evaluate(
      (value) => (document.documentElement.style.colorScheme = value),
      scheme,
    );
    await page.locator("#reload").hover();
    await expect(page.locator(".mu-tooltip").first()).toHaveText("刷新");
    await expect(page.locator(".mu-tooltip").first()).toHaveCSS(
      "background-color",
      background,
    );
    await page.mouse.move(0, 200);
    await page.locator("#reload").evaluate((el) => el.blur());
    await page.keyboard.press("Escape");
    await expect(page.locator(".mu-tooltip")).toHaveCount(0);
  }
  await page.locator("#reload").click();
  expect(await page.evaluate(() => window.calls)).toContain("reload");
  await page.evaluate(() =>
    window.changed({
      url: "",
      loading: true,
      canGoBack: true,
      canGoForward: true,
    }),
  );
  await expect(page.locator("#reload")).toHaveAttribute(
    "aria-label",
    "停止加载",
  );
  await page.locator("#reload").click();
  expect(await page.evaluate(() => window.calls)).toContain("stop");
  expect(errors).toEqual([]);
  console.log(
    "PASS: shared browser tooltips, light/dark colors, dynamic labels and retained click handlers.",
  );
} finally {
  await browser.close();
  server.close();
}
