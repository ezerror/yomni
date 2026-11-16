import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { accountPage, setupAdministrator } from "./account-pages.mjs";

const data = await mkdtemp(join(tmpdir(), "yomni-connector-host-"));
const plugins = join(data, "empty-plugins");
const output = resolve("artifacts/connector-settings/host");
await mkdir(plugins);
await mkdir(output, { recursive: true });
const server = createServer(async (req, res) => {
  if (req.method !== "POST") return void res.writeHead(405).end();
  let body = "";
  for await (const part of req) body += part;
  const request = JSON.parse(body);
  if (request.id === undefined) return void res.writeHead(202).end();
  const result =
    request.method === "initialize"
      ? {
          protocolVersion: "2025-03-26",
          capabilities: { tools: {} },
          serverInfo: { name: "connector-fixture", version: "1" },
        }
      : request.method === "tools/list"
        ? {
            tools: [
              { name: "search_fixture", inputSchema: { type: "object" } },
            ],
          }
        : { content: [{ type: "text", text: "fixture result" }] };
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }));
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const env = {
  ...process.env,
  YOMNI_TEST_DATA: data,
  YOMNI_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
let app;
try {
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env,
  });
  const page = await setupAdministrator(app, await accountPage(app), {
    username: "connector-test",
    password: "Connector-fixture-2026",
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByRole("button", { name: "账户菜单", exact: true }).click();
  await page.getByRole("menuitem", { name: /^设置/ }).click();
  await expect(
    page
      .locator(".settings-nav")
      .getByRole("button", { name: "连接器", exact: true }),
  ).toHaveCount(0);
  await page.locator('[data-workbench-id="connectors"]').click();
  await expect(
    page.getByRole("main", { name: "连接器", exact: true }),
  ).toBeVisible();
  await expect(
    page.locator('[data-workbench-id="connectors"]'),
  ).toHaveAttribute("aria-current", "page");
  await expect(page.locator(".settings-workspace")).toHaveCount(0);
  await page.locator('[data-workbench-id="plugins"]').click();
  await expect(
    page.getByRole("main", { name: "插件", exact: true }),
  ).toBeVisible();
  await page.locator('[data-workbench-id="connectors"]').click();
  await page.getByRole("tab", { name: /连接器目录/ }).click();
  await expect(page.locator(".connector-settings article")).toHaveCount(13);
  await page
    .locator(".connector-settings article")
    .filter({ hasText: "腾讯文档" })
    .getByRole("button", { name: "添加", exact: true })
    .click();
  // Keep the real renderer -> native window-open route, while avoiding an OS
  // browser launch in the test. No browser provider is installed in this profile.
  await app.evaluate(({ shell }) => {
    globalThis.connectorExternalUrls = [];
    shell.openExternal = async (url) => {
      globalThis.connectorExternalUrls.push(url);
    };
  });
  const guide = page.getByRole("link", { name: "查看接入说明" });
  const guideUrl = await guide.getAttribute("href");
  const applicationUrl = page.url();
  await guide.click();
  await guide.focus();
  await page.keyboard.press("Enter");
  await guide.click({ button: "middle" });
  await expect
    .poll(() => app.evaluate(() => globalThis.connectorExternalUrls))
    .toEqual([guideUrl, guideUrl, guideUrl]);
  expect(page.url()).toBe(applicationUrl);
  await expect(page.getByText(/无法打开网页/)).toHaveCount(0);
  await page.getByLabel("连接名称", { exact: true }).fill("Electron docs");
  await page
    .getByLabel("Token", { exact: true })
    .fill("electron-only-fixture-token");
  await page.getByRole("button", { name: "添加连接", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "保存", exact: true }),
  ).toBeEnabled();
  await expect(page.getByLabel("Token", { exact: true })).toHaveValue("");
  const accounts = await page.evaluate(() => window.yomni.connectors.list());
  expect(accounts).toHaveLength(1);
  expect(JSON.stringify(accounts)).not.toContain("electron-only-fixture-token");
  expect(await page.evaluate(() => window.yomni.mcp.list())).toEqual([]);
  expect(await readFile(join(data, "connectors.json"), "utf8")).not.toContain(
    "electron-only-fixture-token",
  );
  await page.getByRole("button", { name: "返回连接器", exact: true }).click();
  await page
    .getByRole("button", { name: "添加自定义连接器", exact: true })
    .click();
  await page.getByLabel("服务名称", { exact: true }).fill("Local MCP fixture");
  await page
    .getByLabel("URL", { exact: true })
    .fill(`http://127.0.0.1:${server.address().port}/mcp`);
  await page.getByRole("button", { name: "保存配置", exact: true }).click();
  const row = page
    .locator(".connector-settings article")
    .filter({ hasText: "Local MCP fixture" });
  await expect(row).toBeVisible();
  await row.getByRole("switch").click();
  await expect(row).toContainText("已连接");
  const connected = await page.evaluate(() =>
    window.yomni.connectors.list({ projectId: null }),
  );
  expect(
    connected.find((item) => item.name === "Local MCP fixture"),
  ).toMatchObject({
    source: { kind: "custom" },
    state: "connected",
    tools: ["search_fixture"],
  });
  await page.getByRole("tab", { name: /连接器目录/ }).click();
  for (const mode of ["light", "dark"]) {
    await page.evaluate((mode) => {
      localStorage.setItem(
        "yomni.theme",
        JSON.stringify({ mode, lightThemeId: "yomni", darkThemeId: "yomni" }),
      );
    }, mode);
    await page.reload();
    await page.locator('[data-workbench-id="connectors"]').click();
    await page.getByRole("tab", { name: /连接器目录/ }).click();
    await expect(page.locator(".desktop-settings-ui")).toHaveAttribute(
      "data-theme",
      mode,
    );
    await expect(page.locator(".connector-settings article")).toHaveCount(13);
    expect(
      await page
        .locator(".connector-logo img")
        .evaluateAll((images) =>
          images.every((image) => image.complete && image.naturalWidth > 0),
        ),
    ).toBe(true);
    await page.screenshot({
      path: join(output, `catalog-${mode}.png`),
      animations: "disabled",
    });
    await page.getByRole("tab", { name: /已添加/ }).click();
    await expect(row).toContainText("已连接");
    await page.screenshot({
      path: join(output, `added-${mode}.png`),
      animations: "disabled",
    });
    await page
      .locator(".connector-settings article")
      .filter({ hasText: "Electron docs" })
      .getByRole("button", { name: /Electron docs/ })
      .click();
    await expect(page.getByLabel("Token", { exact: true })).toHaveValue("");
    await page.screenshot({
      path: join(output, `account-${mode}.png`),
      animations: "disabled",
    });
    await page.getByRole("button", { name: "返回连接器", exact: true }).click();
    await row.getByRole("button", { name: /Local MCP fixture/ }).click();
    await expect(page.locator(".extension-tools")).toContainText(
      "search_fixture",
    );
    await page.screenshot({
      path: join(output, `custom-${mode}.png`),
      animations: "disabled",
    });
  }
  await page
    .locator('[data-workbench-id="connectors"]')
    .click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "移到新对话下方", exact: true })
    .click();
  await expect(
    page.locator('.app-sidebar-workbenches [data-workbench-id="connectors"]'),
  ).toBeVisible();
  await page.reload();
  await page.locator('[data-workbench-id="connectors"]').click();
  await expect(
    page.getByRole("main", { name: "连接器", exact: true }),
  ).toBeVisible();
  await page
    .locator('[data-workbench-id="connectors"]')
    .click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "移回左侧按钮栏", exact: true })
    .click();
  await expect(
    page.locator('.activity-bar [data-workbench-id="connectors"]'),
  ).toBeVisible();
  expect(errors).toEqual([]);
  console.log(
    "Connector Electron passed: system browser guide links (click, keyboard, middle-click) without a browser provider, peer connector/plugin workbenches, no settings entry, persistent dock/undock, real preload/IPC, encrypted account fields, legacy custom MCP and local tool discovery.",
  );
} finally {
  await app?.close();
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
}
