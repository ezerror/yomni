import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { createServer } from "node:http";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";

const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: `
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { UiProvider } from "@yomni/ui";
import { PluginUiProvider } from "./src/renderer/src/features/plugin-ui/PluginUiProvider";
import { ToolTimeline } from "./src/renderer/src/features/chat/ToolTimeline";
import { zhCN } from "./src/renderer/src/i18n/locales/zh-CN";
import "@yomni/ui/styles.css";
await i18n.use(initReactI18next).init({ lng: "zh-CN", resources: { "zh-CN": { core: zhCN } }, defaultNS: "core" });
const id = "mcp_01234567890123456789012345678901";
const native = { id: "native_read", title: "读取文件", description: "", inputSchema: {}, requiredPermissions: [] };
let listener;
window.registryScopes = [];
window.pal = {
 plugins: { list: async () => ({ plugins: [{ toolDefinitions: [native] }] }), uiList: async () => [], onUiChanged: () => () => {} },
 userAccounts: { onChanged: () => () => {} },
 tools: { settings: async scope => { window.registryScopes.push(scope); return { tools: [{ definition: { ...native, id, title: (scope.projectId === "a" ? "Notion Work" : "Notion Personal") + " / notion-fetch" } }] }; } },
 runs: { onEvent: fn => { listener = fn; return () => {}; } },
};
window.refreshLabels = () => listener?.({ type: "run.started", sessionId: "session" });
const calls = [{ id: "old-call", name: id, title: id, input: {} }, { id: "native-call", name: native.id, input: {} }];
const results = new Map(calls.map(call => [call.id, { id: call.id + "-result", role: "tool", content: "{}", createdAt: "" }]));
function App() {
 const [project, setProject] = useState("a"); const [theme, setTheme] = useState("light");
 window.setProject = setProject; window.setTheme = setTheme;
 return <UiProvider theme={theme} locale="zh-CN"><PluginUiProvider projectId={project} sessionId="session" openConversation={async () => false}><main style={{ padding: 32, minHeight: "100vh", color: "var(--mu-ink)", background: "var(--mu-page)" }}><ToolTimeline calls={calls} results={results} /></main></PluginUiProvider></UiProvider>;
}
createRoot(document.getElementById("root")).render(<App />);
`,
  },
  bundle: true,
  format: "esm",
  write: false,
  outdir: "mcp-labels-test",
  jsx: "automatic",
  loader: {
    ".woff2": "dataurl",
    ".ttf": "dataurl",
    ".webp": "dataurl",
    ".png": "dataurl",
    ".svg": "dataurl",
  },
  alias: {
    react: resolve("../../node_modules/react"),
    "react-dom": resolve("../../node_modules/react-dom"),
  },
});
const js = bundle.outputFiles.find((file) => file.path.endsWith(".js"));
const css = bundle.outputFiles.find((file) => file.path.endsWith(".css"));
const server = createServer((req, res) => {
  res.setHeader(
    "Content-Type",
    req.url === "/"
      ? "text/html"
      : req.url === "/app.css"
        ? "text/css"
        : "text/javascript",
  );
  res.end(
    req.url === "/"
      ? '<meta charset="utf-8"><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script>'
      : req.url === "/app.css"
        ? css.contents
        : js.contents,
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
let browser;
try {
  browser = await chromium.launch({
    headless: true,
    ...((process.env.YOMNI_TEST_BROWSER ?? process.env.PAL_TEST_BROWSER)
      ? {
          executablePath:
            process.env.YOMNI_TEST_BROWSER ?? process.env.PAL_TEST_BROWSER,
        }
      : process.platform === "win32"
        ? { channel: "msedge" }
        : {}),
  });
  const page = await browser.newPage({
    viewport: { width: 1000, height: 500 },
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await expect(
    page.getByText("Notion Work / notion-fetch", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("读取文件", { exact: true })).toBeVisible();
  await expect(
    page.getByText("mcp_01234567890123456789012345678901", { exact: true }),
  ).toHaveCount(0);
  await page.evaluate(() => window.setProject("b"));
  await expect(
    page.getByText("Notion Personal / notion-fetch", { exact: true }),
  ).toBeVisible();
  await page.evaluate(() => window.refreshLabels());
  await expect
    .poll(() => page.evaluate(() => window.registryScopes.length))
    .toBeGreaterThanOrEqual(3);
  await expect(
    page.getByText("Notion Personal / notion-fetch", { exact: true }),
  ).toBeVisible();
  const output = resolve("artifacts/connector-tool-labels");
  await mkdir(output, { recursive: true });
  await page.screenshot({
    path: resolve(output, "light.png"),
    animations: "disabled",
  });
  await page.evaluate(() => window.setTheme("dark"));
  await expect(page.locator(".mu-scope").first()).toHaveAttribute(
    "data-theme",
    "dark",
  );
  await page.screenshot({
    path: resolve(output, "dark.png"),
    animations: "disabled",
  });
  expect(errors).toEqual([]);
  console.log(
    "MCP labels passed: historical hashed calls use registry names, native labels retained, project switches and run refreshes update metadata.",
  );
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
}
