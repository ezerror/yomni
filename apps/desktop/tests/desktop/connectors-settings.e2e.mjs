import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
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
import { ConnectorSettingsPage } from "./src/renderer/src/features/settings/connectors/ConnectorSettingsPage";
import { builtinConnectors } from "./src/main/connectors/connector-catalog";
import { zhCN as zh } from "./src/renderer/src/i18n/locales/zh-CN";
import { en } from "./src/renderer/src/i18n/locales/en";
import "@yomni/ui/styles.css";
import "./src/renderer/src/features/settings/settings.css";
await i18n.use(initReactI18next).init({ lng: "zh", resources: { zh: { core: zh }, en: { core: en } }, defaultNS: "core" });
const catalog = builtinConnectors.map(entry => ({ ...entry, id: "builtin:" + entry.id, source: { kind: "builtin" }, available: true }));
catalog.push({ id: "plugin:local", name: "Local files", description: "Plugin tools", source: { kind: "plugin", pluginId: "example.local", name: "Local plugin" }, available: true, connection: { type: "native", toolIds: ["read_file"] } });
const rows = [{ id: "native:plugin:local", definitionId: "plugin:local", name: "Local files", description: "Plugin tools", source: catalog.at(-1).source, connectionType: "native", enabled: true, state: "connected", tools: ["read_file"], configuredFields: [], fieldValues: {}, removable: false }];
rows.push({ id: "connector:knowledge", definitionId: "builtin:notion", name: "团队知识库", description: "Shared workspace", source: { kind: "builtin" }, connectionType: "mcp", enabled: true, state: "connected", authState: "signed-in", tools: ["notion-search", "notion-fetch"], configuredFields: [], fieldValues: {}, removable: true });
rows.push({ id: "custom:development", name: "开发环境", description: "连接本地开发环境中的工具与服务。", source: { kind: "custom" }, connectionType: "mcp", enabled: false, state: "error", tools: [], configuredFields: [], fieldValues: {}, removable: true });
for (const number of [1,2]) rows.push({ ...rows[1], id: "legacy-notion-" + number, name: "Notion", state:"disconnected", enabled:false });
rows.push({ id:"connector:yuque-optional", definitionId:"builtin:yuque", name:"个人语雀", description:"Yuque account", source:{kind:"builtin"}, connectionType:"mcp", enabled:false, state:"disconnected", tools:[], configuredFields:["token","host"], fieldValues:{host:"https://space.yuque.com"}, removable:true });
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
    update: async input => {
      window.calls.push({ action: "update", input });
      const row = rows.find(row => row.id === input.id);
      row.name = input.name;
      for (const [key,value] of Object.entries(input.values ?? {})) {
        if (value === null) { delete row.fieldValues[key]; row.configuredFields = row.configuredFields.filter(id => id !== key); }
        else if (!row.configuredFields.includes(key)) row.configuredFields.push(key);
      }
    },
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
  loader: {
    ".woff2": "dataurl",
    ".ttf": "dataurl",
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
    viewport: { width: 1160, height: 900 },
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await expect(
    page.getByRole("heading", { name: "连接器", exact: true }),
  ).toBeVisible();
  const images = resolve("artifacts/connector-settings");
  await mkdir(images, { recursive: true });
  const visualChecks = [];
  const capture = async (name) => {
    for (const theme of ["light", "dark"]) {
      await page.evaluate((theme) => window.setTheme(theme), theme);
      await expect(page.locator(".mu-scope").first()).toHaveAttribute(
        "data-theme",
        theme,
      );
      await page.screenshot({
        path: resolve(images, `${name}-${theme}.png`),
        fullPage: true,
        animations: "disabled",
      });
      const metrics = await page.evaluate(() => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext("2d");
        const rgba = (color) => {
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = color;
          ctx.fillRect(0, 0, 1, 1);
          return [...ctx.getImageData(0, 0, 1, 1).data];
        };
        const luminance = (c) =>
          c
            .slice(0, 3)
            .map((v) => v / 255)
            .map((v) =>
              v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4,
            )
            .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
        const ratios = [
          ...document.querySelectorAll(
            ".connector-card .mu-card-description,.connector-group-heading h2,.connector-status,.connector-guide p,.connector-form .mu-form-item-copy small,.connector-settings .mu-form-item-copy strong,.connector-secret-note,.connector-settings button.mu-button:not(:disabled),.connector-tabs .mu-tabs-trigger",
          ),
        ]
          .filter(
            (el) => el.getBoundingClientRect().width && el.textContent.trim(),
          )
          .map((el) => {
            const backgrounds = [];
            for (let p = el; p; p = p.parentElement)
              backgrounds.push(rgba(getComputedStyle(p).backgroundColor));
            let bg = [255, 255, 255, 255];
            for (const next of backgrounds.reverse())
              bg = next
                .slice(0, 3)
                .map(
                  (v, i) => (v * next[3]) / 255 + bg[i] * (1 - next[3] / 255),
                )
                .concat(255);
            const fg = rgba(getComputedStyle(el).color);
            const composed = fg
              .slice(0, 3)
              .map((v, i) => (v * fg[3]) / 255 + bg[i] * (1 - fg[3] / 255))
              .concat(255);
            const a = luminance(bg),
              b = luminance(composed);
            return {
              text: el.textContent.trim().slice(0, 36),
              ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
            };
          });
        return {
          overflow: document.documentElement.scrollWidth > innerWidth,
          minimumTextContrast: Math.min(...ratios.map((item) => item.ratio)),
          ratios,
          loadedBrandIcons: [
            ...document.querySelectorAll(".connector-logo img"),
          ].every((img) => img.complete && img.naturalWidth > 0),
        };
      });
      expect(metrics.overflow).toBe(false);
      expect(metrics.loadedBrandIcons).toBe(true);
      if (metrics.minimumTextContrast < 4.5)
        console.error(
          name,
          theme,
          metrics.ratios.filter((item) => item.ratio < 4.5),
        );
      expect(metrics.minimumTextContrast).toBeGreaterThanOrEqual(4.5);
      visualChecks.push({
        name,
        theme,
        width: page.viewportSize().width,
        ...metrics,
      });
    }
    await page.evaluate(() => window.setTheme("light"));
  };
  await expect(
    page.getByRole("button", { name: "Notion · 连接 1", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Notion · 连接 2", exact: true }),
  ).toBeVisible();
  await capture("added");
  await page.getByRole("tab", { name: /连接器目录/ }).click();
  await expect(page.locator(".connector-logo img")).toHaveCount(13);
  await capture("catalog");
  for (const [name, url] of [
    ["腾讯文档", "https://docs.qq.com/open/auth/mcp.html"],
    ["腾讯会议", "https://meeting.tencent.com/ai-skill.html"],
    [
      "语雀",
      "https://github.com/yuque/yuque-mcp-server/blob/main/README.zh-CN.md",
    ],
  ]) {
    await page
      .locator("article")
      .filter({ hasText: name })
      .getByRole("button", { name: "添加", exact: true })
      .click();
    await expect(
      page.getByRole("link", { name: "查看接入说明" }),
    ).toHaveAttribute("href", url);
    await page.getByRole("button", { name: "返回连接器", exact: true }).click();
  }
  await page.getByRole("tab", { name: /已添加/ }).click();
  await page.getByRole("button", { name: "个人语雀", exact: true }).click();
  await expect(
    page.getByLabel("语雀空间地址（可选）", { exact: true }),
  ).toHaveValue("https://space.yuque.com");
  await page.getByLabel("语雀空间地址（可选）", { exact: true }).fill("");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  expect(
    await page.evaluate(
      () =>
        window.calls.find(
          (call) =>
            call.action === "update" &&
            call.input.id === "connector:yuque-optional",
        ).input.values,
    ),
  ).toEqual({ host: null });
  await page.getByRole("button", { name: "返回连接器", exact: true }).click();
  await page.getByRole("button", { name: "个人语雀", exact: true }).click();
  await expect(
    page.getByLabel("语雀空间地址（可选）", { exact: true }),
  ).toHaveValue("");
  await expect(page.getByPlaceholder("已保存，留空保持原值")).toBeVisible();
  await page.getByRole("button", { name: "返回连接器", exact: true }).click();
  await page.getByRole("tab", { name: /连接器目录/ }).click();
  const docs = page.locator("article").filter({ hasText: "腾讯文档" });
  await docs.getByRole("button", { name: "添加", exact: true }).click();
  await capture("token-setup");
  await page.getByLabel("连接名称", { exact: true }).fill("团队文档");
  await page.getByLabel("Token", { exact: true }).fill("synthetic-ui-secret");
  await page.getByRole("button", { name: "添加连接", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "团队文档", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Token", { exact: true })).toHaveValue("");
  await expect(page.getByPlaceholder("已保存，留空保持原值")).toBeVisible();
  await capture("connection-detail");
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
      () =>
        window.calls.find(
          (call) =>
            call.action === "update" &&
            call.input.id !== "connector:yuque-optional",
        ).input.values,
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
  await capture("oauth-setup");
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
  await capture("custom-http");
  expect(
    await page
      .locator(".connector-custom-form")
      .evaluate(
        (el) => getComputedStyle(el).gridTemplateColumns.split(" ").length,
      ),
  ).toBe(2);
  await page.getByRole("button", { name: "导入 JSON", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await capture("custom-import");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "取消", exact: true })
    .click();
  await page.getByRole("combobox", { name: "连接方式", exact: true }).click();
  await page.getByRole("option", { name: "stdio", exact: true }).click();
  await capture("custom-stdio");
  await page.setViewportSize({ width: 560, height: 900 });
  await capture("custom-narrow");
  expect(
    await page
      .locator(".connector-custom-form")
      .evaluate(
        (el) => getComputedStyle(el).gridTemplateColumns.split(" ").length,
      ),
  ).toBe(1);
  await page.setViewportSize({ width: 1160, height: 900 });
  await page.getByRole("combobox", { name: "连接方式", exact: true }).click();
  await page
    .getByRole("option", { name: "Streamable HTTP", exact: true })
    .click();
  await page.getByLabel("服务名称", { exact: true }).fill("Custom MCP");
  await page.getByLabel("URL", { exact: true }).fill("https://example.com/mcp");
  await page.getByRole("button", { name: "保存配置", exact: true }).click();
  expect(
    await page.evaluate(() =>
      window.calls.some((call) => call.action === "custom-save"),
    ),
  ).toBe(true);
  await page.getByRole("tab", { name: /连接器目录/ }).click();
  await page.getByRole("textbox", { name: "搜索连接器" }).fill("Notion");
  await expect(page.locator("article")).toHaveCount(1);
  await page
    .getByRole("textbox", { name: "搜索连接器" })
    .fill("missing-service");
  await expect(page.getByText("没有匹配的连接器。")).toBeVisible();
  await page.getByRole("button", { name: "清除搜索", exact: true }).click();
  await page.setViewportSize({ width: 560, height: 900 });
  await capture("catalog-narrow");
  await page.getByRole("button", { name: "腾讯文档", exact: true }).click();
  await capture("token-narrow");
  await writeFile(
    resolve(images, "visual-review.json"),
    JSON.stringify(visualChecks, null, 2),
  );
  expect(errors).toEqual([]);
  console.log(
    "Connector UI passed: catalog, account creation, secret retention, scoped connect, OAuth cancellation, native group, custom MCP, search, light/dark rendering.",
  );
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
}
