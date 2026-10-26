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
import { UiProvider } from "@anypal/ui";
import { ConnectorSettingsPage } from "./src/renderer/src/features/settings/connectors/ConnectorSettingsPage";
import { builtinConnectors } from "./src/main/connectors/connector-catalog";
import { zhCN as zh } from "./src/renderer/src/i18n/locales/zh-CN";
import { en } from "./src/renderer/src/i18n/locales/en";
import "@anypal/ui/styles.css";
import "./src/renderer/src/features/settings/settings.css";
await i18n.use(initReactI18next).init({ lng: "zh", resources: { zh: { core: zh }, en: { core: en } }, defaultNS: "core" });
const catalog = builtinConnectors.map(entry => ({ ...entry, id: "builtin:" + entry.id, source: { kind: "builtin" }, available: true }));
catalog.push({ id: "plugin:local", name: "Local files", description: "Plugin tools", source: { kind: "plugin", pluginId: "example.local", name: "Local plugin" }, available: true, connection: { type: "native", toolIds: ["read_file"] } });
const rows = [{ id: "native:plugin:local", definitionId: "plugin:local", name: "Local files", description: "Plugin tools", source: catalog.at(-1).source, connectionType: "native", enabled: true, state: "connected", tools: ["read_file"], configuredFields: [], fieldValues: {}, removable: false }];
window.calls = [];
window.pal = {
  plugins: { list: async () => ({ plugins: [], errors: [] }), onUiChanged: () => () => {} },
  userAccounts: { onChanged: () => () => {} },
  tools: { settings: async () => ({ tools: [] }) },
  mcp: { list: async () => [], save: async input => window.calls.push({ action: "custom-save", input }), importConfigs: async source => { JSON.parse(source); window.calls.push({ action: "custom-import" }); } },
  connectors: {
    catalog: async () => catalog,
    list: async () => [...rows],
    create: async input => {
      window.calls.push({ action: "create", input });
      const definition = catalog.find(entry => entry.id === input.definitionId);
      const id = "connector:" + rows.length;
      rows.push({ id, definitionId: definition.id, name: input.name, description: definition.description, source: definition.source, connectionType: "mcp", enabled: false, state: "disconnected", authState: definition.connection.config.oauth ? "signed-out" : undefined, tools: [], configuredFields: Object.keys(input.values), fieldValues: {}, removable: true });
      return id;
    },
    update: async input => { window.calls.push({ action: "update", input }); Object.assign(rows.find(row => row.id === input.id), { name: input.name }); },
    connect: async (id, scope) => { window.calls.push({ action: "connect", scope }); Object.assign(rows.find(row => row.id === id), { state: "connected", enabled: true, tools: ["search_docs"] }); },
    setEnabled: async (id, enabled, scope) => { window.calls.push({ action: "enable", enabled, scope }); rows.find(row => row.id === id).enabled = enabled; },
    login: async id => { await new Promise(resolve => { window.finishLogin = resolve; }); },
    cancelLogin: async () => { window.calls.push({ action: "cancel-login" }); window.finishLogin?.(); },
    remove: async id => { rows.splice(rows.findIndex(row => row.id === id), 1); },
  },
};
function App() {
  const [theme, setTheme] = useState("light");
  window.setTheme = setTheme;
  return <UiProvider theme={theme} locale="zh-CN" density="compact" className="desktop-settings-ui mu-settings-codex"><main style={{ background: "var(--mu-page)", color: "var(--mu-ink)", padding: "24px", minHeight: "100vh" }}><ConnectorSettingsPage projectId="project-demo" sessionId="11111111-1111-4111-8111-111111111111" /></main></UiProvider>;
}
createRoot(document.getElementById("root")).render(<App />);
`,
  },
  bundle: true,
  format: "esm",
  write: false,
  outdir: "connector-settings-test",
  jsx: "automatic",
  loader: { ".woff2": "dataurl", ".ttf": "dataurl" },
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
      ? '<meta charset="utf-8"><link rel="stylesheet" href="/app.css"><style>body{margin:0;font-family:system-ui}main{box-sizing:border-box}</style><div id="root"></div><script type="module" src="/app.js"></script>'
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
    ...(process.env.PAL_TEST_BROWSER
      ? { executablePath: process.env.PAL_TEST_BROWSER }
      : process.platform === "win32"
        ? { channel: "msedge" }
        : {}),
  });
  const page = await browser.newPage({
    viewport: { width: 1160, height: 900 },
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await expect(
    page.getByRole("heading", { name: "连接器", exact: true }),
  ).toBeVisible();
  await page.getByRole("tab", { name: /连接器目录/ }).click();
  const docs = page.locator("article").filter({ hasText: "腾讯文档" });
  await docs.getByRole("button", { name: "添加", exact: true }).click();
  await page.getByLabel("连接名称", { exact: true }).fill("团队文档");
  await page.getByLabel("Token", { exact: true }).fill("synthetic-ui-secret");
  await page.getByRole("button", { name: "添加连接", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "团队文档", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Token", { exact: true })).toHaveValue("");
  await expect(page.getByPlaceholder("已保存，留空保持原值")).toBeVisible();
  await page.getByRole("button", { name: "连接并检查工具" }).click();
  await expect(page.getByText("search_docs", { exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        window.calls.find((call) => call.action === "connect").scope.projectId,
    ),
  ).toBe("project-demo");
  await page.getByLabel("连接名称", { exact: true }).fill("文档账号");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  expect(
    await page.evaluate(
      () => window.calls.find((call) => call.action === "update").input.values,
    ),
  ).toEqual({});
  await page.getByRole("button", { name: "返回连接器" }).click();
  await expect(
    page.locator("article").filter({ hasText: "文档账号" }),
  ).toBeVisible();
  await page.getByRole("tab", { name: /连接器目录/ }).click();
  await page
    .locator("article")
    .filter({ hasText: "Notion" })
    .getByRole("button", { name: "添加", exact: true })
    .click();
  await page.getByRole("button", { name: "添加连接", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "登录授权", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "登录授权", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "取消授权", exact: true }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "取消授权", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "登录授权", exact: true }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "返回连接器" }).click();
  await page.locator("article").filter({ hasText: "Local files" }).click();
  await expect(
    page.getByRole("button", { name: "移除连接", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByLabel("Token", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "返回连接器" }).click();
  await page
    .getByRole("button", { name: "添加自定义连接器", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "添加自定义连接器", exact: true }),
  ).toBeVisible();
  await page.getByLabel("服务名称", { exact: true }).fill("Custom MCP");
  await page.getByLabel("URL", { exact: true }).fill("https://example.com/mcp");
  await page.getByRole("button", { name: "保存配置", exact: true }).click();
  expect(
    await page.evaluate(() =>
      window.calls.some((call) => call.action === "custom-save"),
    ),
  ).toBe(true);
  await page.getByRole("tab", { name: /连接器目录/ }).click();
  const images = resolve("artifacts/connector-settings");
  await mkdir(images, { recursive: true });
  await page.screenshot({
    path: resolve(images, "catalog-light.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.evaluate(() => window.setTheme("dark"));
  await expect(page.locator(".mu-scope").first()).toHaveAttribute(
    "data-theme",
    "dark",
  );
  await page.screenshot({
    path: resolve(images, "catalog-dark.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.getByRole("textbox", { name: "搜索连接器" }).fill("Notion");
  await expect(page.locator("article")).toHaveCount(1);
  await page
    .getByRole("textbox", { name: "搜索连接器" })
    .fill("missing-service");
  await expect(page.getByText("没有匹配的连接器。")).toBeVisible();
  expect(errors).toEqual([]);
  console.log(
    "Connector UI passed: catalog, account creation, secret retention, scoped connect, OAuth cancellation, native group, custom MCP, search, light/dark rendering.",
  );
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
}
