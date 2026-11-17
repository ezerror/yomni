import assert from "node:assert/strict";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer, loadConfigFromFile } from "vite";
import { chromium, expect } from "@playwright/test";

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
process.chdir(root);
const loaded = await loadConfigFromFile(
  { command: "serve", mode: "development" },
  resolve(root, "../../plugins/workbench/vite.config.ts"),
);
const renderer = loaded.config;
const legacy =
  (process.env.YOMNI_MARKDOWN_LEGACY_WORKER_RESOLUTION ??
    process.env.YOMNI_MARKDOWN_LEGACY_WORKER_RESOLUTION) === "1";
if (legacy)
  renderer.resolve.alias = renderer.resolve.alias.filter(
    (item) => item.find !== "hast-util-from-html-isomorphic",
  );
const content =
  "Normal **reasoning** text, with a list:\n\n- first\n- second\n\n".repeat(
    80,
  ) + "\n$x^2$\n\n```typescript\nconst value = 42;\n```";
const fixture = `import React from 'react';import{createRoot}from'react-dom/client';
import i18next from'i18next';import{initReactI18next}from'react-i18next';
import{MessageMarkdown}from'/features/chat/MessageMarkdown.tsx';
import'/features/chat/messages.css';
i18next.use(initReactI18next).init({lng:'en',resources:{},initImmediate:false});
if(new URL(location.href).searchParams.has('fail'))window.Worker=class{constructor(){throw new Error('fixture-worker-unavailable')}};
createRoot(document.getElementById('app')).render(React.createElement('div',{className:'markdown',style:{fontFamily:'Arial',fontSize:13,lineHeight:1.6}},React.createElement(MessageMarkdown,{content:${JSON.stringify(content)}})));`;
const server = await createServer({
  ...renderer,
  configFile: false,
  logLevel: "warn",
  root: renderer.root,
  optimizeDeps: { entries: [] },
  plugins: [
    ...renderer.plugins,
    {
      name: "markdown-worker-dev-probe",
      configureServer(server) {
        server.middlewares.use(async (request, response, next) => {
          if (request.url?.split("?")[0] !== "/__markdown_probe") return next();
          response.setHeader("Content-Type", "text/html");
          response.end(
            await server.transformIndexHtml(
              request.url,
              '<!doctype html><html><head><style>body{--yomni-soft:#eee;--yomni-ink:#222;margin:20px;width:700px}</style></head><body><div id="app"></div><script type="module" src="/@id/virtual:markdown-worker-probe.tsx"></script></body></html>',
            ),
          );
        });
      },
      resolveId(id) {
        if (id === "virtual:markdown-worker-probe.tsx")
          return "\0markdown-worker-probe.tsx";
      },
      load(id) {
        if (id === "\0markdown-worker-probe.tsx") return fixture;
      },
    },
  ],
  server: { ...renderer.server, host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  await server.listen();
  const base = server.resolvedUrls.local[0];
  browser = await chromium.launch({
    headless: true,
    ...(process.platform === "win32" ? { channel: "msedge" } : {}),
  });
  const page = await browser.newPage();
  const errors = [],
    warnings = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "warning" && message.text().includes("[Markdown]"))
      warnings.push(message.text());
  });
  await page.goto(new URL("__markdown_probe", base).href);
  if (legacy) {
    await expect(page.locator(".markdown-plain-fallback")).toBeVisible({
      timeout: 30000,
    });
    assert.ok(
      warnings.some((value) => /DOMParser/.test(value)),
      JSON.stringify(warnings),
    );
    console.log(
      "Reproduced: development worker selects a DOM-only dependency and falls back.",
    );
  } else {
    await expect(page.locator(".markdown-document")).toHaveAttribute(
      "aria-busy",
      "false",
      { timeout: 30000 },
    );
    await expect(page.locator(".markdown-plain-fallback")).toHaveCount(0);
    await expect(page.locator(".katex")).toBeVisible();
    await expect(page.locator(".hljs-keyword")).toHaveText("const");
    assert.deepEqual(warnings, []);
  }
  await page.goto(new URL("__markdown_probe?fail=1", base).href);
  const fallback = page.locator(".markdown-plain-fallback");
  await expect(fallback).toBeVisible({ timeout: 30000 });
  const appearance = await fallback.evaluate((node) => {
    const style = getComputedStyle(node),
      parent = getComputedStyle(node.parentElement);
    return {
      tag: node.tagName,
      font: style.fontFamily,
      parentFont: parent.fontFamily,
      padding: style.padding,
      background: style.backgroundColor,
      whiteSpace: style.whiteSpace,
      text: node.textContent,
    };
  });
  assert.equal(appearance.tag, "DIV");
  assert.equal(appearance.font, appearance.parentFont);
  assert.equal(appearance.padding, "0px");
  assert.equal(appearance.background, "rgba(0, 0, 0, 0)");
  assert.equal(appearance.whiteSpace, "pre-wrap");
  assert.equal(appearance.text, content);
  assert.deepEqual(errors, []);
  console.log(
    "PASS: real Vite development worker renders rich Markdown; forced failure preserves complete text in the normal body font, without a code block background.",
  );
} finally {
  await browser?.close();
  await server.close();
}
