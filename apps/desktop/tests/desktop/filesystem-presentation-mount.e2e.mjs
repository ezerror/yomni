import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { bundledPluginPath } from "./bundled-plugins.mjs";
const source = await readFile(
  process.env.YOMNI_TEST_FILE_MODULE ??
    process.env.YOMNI_TEST_FILE_MODULE ??
    bundledPluginPath("filesystem", "dist/ui/write-result.js"),
  "utf8",
);
const css = (
  await build({
    entryPoints: ["../../packages/ui/dist/styles.css"],
    bundle: true,
    write: false,
    outdir: "artifacts/desktop/filesystem-presentation/css",
    loader: { ".woff2": "file", ".woff": "file", ".ttf": "file" },
  })
).outputFiles.find((file) => file.path.endsWith(".css")).text;
const artifacts = resolve("artifacts/desktop/filesystem-presentation");
await mkdir(artifacts, { recursive: true });
const harness = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
  import * as React from "react";
  import { createRoot } from "react-dom/client";
  import { UiProvider } from "@yomni/ui";
  import { loadTrustedComponent } from "./../../plugins/workbench/src/frontend/features/plugin-ui/trusted-renderer-module";
  const Component = await loadTrustedComponent(await (await fetch("/component.js")).text());
  const shadow = document.getElementById("panel").attachShadow({mode:"open"});
  const style = document.createElement("style"); style.textContent = await (await fetch("/style.css")).text(); shadow.append(style);
  const container = document.createElement("div"); shadow.append(container);
  const root = createRoot(container);
  window.listeners = []; window.calls = [];
  window.makeApi = (label, wait = false) => ({ signal: new AbortController().signal,
    command: { execute: async (id, input) => {
      window.calls.push({id, input});
      if (wait) await new Promise(done => { window.release = done; });
      return {title:"文件变更", data:{status:"applied", path:label, before:"old", after:"new", changes:[{path:label,before:"old",after:"new"}]}};
    } }, onInvalidate: listener => { window.listeners.push(listener); return () => { window.listeners = window.listeners.filter(x => x !== listener); }; }
  });
  window.render = (api, theme = "light", approval = false) => root.render(React.createElement(UiProvider, {theme, density:"compact", locale:"zh-CN", style:{background:"var(--yomni-page)",minHeight:650,padding:12}},
    React.createElement(Component, {api, context:{locale:"zh-CN",tool:{name:"filesystem_copy",input:{},result:"{}",phase:approval?"approval":"result"}},
      presentation:{state:"done",open:true,onOpenChange:()=>{},fallback:React.createElement("p",{"data-testid":"loading"},"Loading")}})));
  window.unmount = () => root.unmount(); window.ready = true;
`,
  },
  bundle: true,
  platform: "browser",
  format: "esm",
  write: false,
  loader: { ".css": "text" },
  alias: {
    react: resolve("../../node_modules/react"),
    "react-dom": resolve("../../node_modules/react-dom"),
  },
  define: { "process.env.NODE_ENV": '"production"' },
});
const server = createServer((req, res) => {
  const body =
    req.url === "/"
      ? '<!doctype html><meta charset="utf-8"><div id="panel"></div><script type="module" src="/harness.js"></script>'
      : req.url === "/component.js"
        ? source
        : req.url === "/style.css"
          ? css
          : harness.outputFiles[0].contents;
  res.setHeader(
    "Content-Type",
    req.url === "/"
      ? "text/html"
      : req.url === "/style.css"
        ? "text/css"
        : "text/javascript",
  );
  res.end(body);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
let browser;
try {
  browser = await chromium.launch({
    headless: true,
    ...(process.platform === "win32" ? { channel: "msedge" } : {}),
  });
  const page = await browser.newPage({
    viewport: { width: 1000, height: 700 },
  });
  const errors = [];
  page.on("pageerror", (error) => {
    errors.push(error.message);
    console.error(error.message);
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.waitForFunction(() => window.ready);
  await page.evaluate(() => {
    window.api = window.makeApi("first.txt", true);
    window.render(window.api);
  });
  await expect(page.getByTestId("loading")).toBeVisible();
  await page.evaluate(() => window.release());
  await expect(
    page.getByText("first.txt", { exact: true }).first(),
  ).toBeVisible();
  await page.evaluate(() => window.render(window.api, "dark"));
  await expect(page.locator(".yomni-tool-execution")).toHaveCSS(
    "color",
    "rgb(236, 237, 240)",
  );
  await page.screenshot({ path: resolve(artifacts, "dark.png") });
  await page.evaluate(() => {
    window.next = window.makeApi("second.txt", true);
    window.render(window.next, "light");
  });
  await expect(page.getByTestId("loading")).toBeVisible();
  await expect(page.getByText("first.txt", { exact: true })).toHaveCount(0);
  await page.evaluate(() => window.release());
  await expect(
    page.getByText("second.txt", { exact: true }).first(),
  ).toBeVisible();
  await expect(page.locator(".yomni-tool-execution")).toHaveCSS(
    "color",
    "rgb(25, 27, 32)",
  );
  await page.screenshot({ path: resolve(artifacts, "light.png") });
  assert.ok(
    await page.evaluate(() =>
      window.calls.every(
        (call) => call.id === "yomni.filesystem.presentation.read",
      ),
    ),
  );
  await page.evaluate(() => window.unmount());
  assert.equal(await page.evaluate(() => window.listeners.length), 0);
  assert.deepEqual(errors, []);
  console.log(
    "Packaged filesystem presentation passed: ShadowRoot, initial fallback, light/dark switch, source replacement, subscription cleanup.",
  );
} finally {
  await browser?.close();
  await new Promise((done) => server.close(done));
}
