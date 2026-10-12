import { createServer } from "vite";
import { chromium, expect } from "@playwright/test";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";

const source = "core/apps/desktop/src/renderer/src";
const content =
  "Inline $x^2$\n\n$$\n\\frac{1}{2}\n$$\n\n```typescript\nconst answer = 42;\n```\n\n```mermaid\ngraph LR\nA[开始]-->B[结束]\n```";
const fixture = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { MessageMarkdown } from '/${source}/features/chat/MessageMarkdown.tsx';
import { PlanSidePanel } from '/${source}/features/chat/PlanDocument.tsx';
import '/${source}/features/chat/messages.css';
i18next.use(initReactI18next).init({ lng: 'zh', resources: {} });
const root = createRoot(document.getElementById('root'));
window.show = (content) => root.render(React.createElement(React.Fragment, null, React.createElement("div", {id: "message", className: "markdown"}, React.createElement(MessageMarkdown, {content})), React.createElement("div", {id: "plan"}, React.createElement(PlanSidePanel, {messageId: "test", content}))));
window.show(${JSON.stringify(content)});
`;
const server = await createServer({
  configFile: false,
  esbuild: { jsx: "automatic" },
  optimizeDeps: { entries: ["fixture.tsx"] },
  root: process.cwd(),
  plugins: [
    {
      name: "markdown-fixture",
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          if (req.url !== "/") return next();
          res.setHeader("Content-Type", "text/html");
          res.end(
            '<html><head><style>:root{--surface:#fff;--text:#222;--text-muted:#666;--border:#ddd;--markdown-space:4px;--font-code:14px;--font-code-family:monospace;color-scheme:light}html[data-theme=dark]{--surface:#202329;--text:#eee;color-scheme:dark}body{background:var(--surface);color:var(--text);max-width:900px;margin:24px auto}</style></head><body><div id="root"></div><script type="module" src="/@id/virtual:markdown-fixture.tsx"></script></body></html>',
          );
        });
      },
      resolveId(id) {
        if (id === "virtual:markdown-fixture.tsx")
          return "\0markdown-fixture.tsx";
      },
      load(id) {
        if (id === "\0markdown-fixture.tsx") return fixture;
      },
    },
  ],
  resolve: { dedupe: ["react", "react-dom"] },
  server: { host: "127.0.0.1", port: 0 },
});
await server.listen();
const edge = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const browser = await chromium.launch(
  existsSync(edge) ? { executablePath: edge } : {},
);
try {
  const page = await browser.newPage();
  page.on("pageerror", (error) => console.error(error));
  page.on("response", (response) => {
    if (response.status() >= 400)
      console.error(response.status(), response.url());
  });
  page.on("console", (message) => {
    if (message.type() === "error") console.error(message.text());
  });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto(server.resolvedUrls.local[0]);
  for (const id of ["message", "plan"]) {
    await expect(page.locator(`#${id} .markdown-mermaid svg`)).toBeVisible({
      timeout: 60000,
    });
    await expect(page.locator(`#${id} .katex-display`)).toBeVisible();
    await expect(page.locator(`#${id} .markdown-mermaid`)).toContainText(
      "开始",
    );
    await expect(page.locator(`#${id} .markdown-mermaid`)).toContainText(
      "结束",
    );
    await expect(page.locator(`#${id} .hljs-keyword`)).toHaveText("const");
    await page
      .locator(`#${id} .markdown-code`)
      .first()
      .getByRole("button")
      .click();
    expect(
      (await page.evaluate(() => navigator.clipboard.readText())).replace(
        /\r\n/g,
        "\n",
      ),
    ).toBe("const answer = 42;\n");
  }
  const artifacts = resolve("artifacts/markdown");
  await mkdir(artifacts, { recursive: true });
  await page.screenshot({
    path: resolve(artifacts, "light.png"),
    fullPage: true,
  });
  const oldSvg = await page.locator("#message .markdown-mermaid").innerHTML();
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
  });
  await expect(page.locator("#message .markdown-mermaid svg")).toBeVisible();
  await expect
    .poll(() => page.locator("#message .markdown-mermaid").innerHTML())
    .not.toBe(oldSvg);
  await page.screenshot({
    path: resolve(artifacts, "dark.png"),
    fullPage: true,
  });
  await page.evaluate(() => window.show("```mermaid\ngraph LR\nA[\n```"));
  await expect(page.locator("#message pre")).toContainText("A[");
  await expect(page.locator("#message .markdown-mermaid")).toHaveCount(0);
  await page.evaluate(() =>
    window.show("```mermaid\nsequenceDiagram\nAlice->>Bob: Hello\n```"),
  );
  await expect(page.locator("#message .markdown-mermaid svg")).toBeVisible();
  await expect(page.locator("#plan .markdown-mermaid svg")).toBeVisible();
  console.log(
    "Markdown browser checks passed: diagrams, math, highlighting, copy, shared sidebar, theme change and invalid-source recovery.",
  );
} finally {
  await browser.close();
  await server.close();
}
