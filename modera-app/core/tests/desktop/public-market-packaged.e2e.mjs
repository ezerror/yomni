import { _electron as electron, expect } from "@playwright/test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
const targetPlugin = process.env.PAL_MARKET_TEST_PLUGIN;
const dependencyPlugin = process.env.PAL_MARKET_TEST_DEPENDENCY;
if (!targetPlugin || !dependencyPlugin || targetPlugin === dependencyPlugin)
  throw new Error(
    "Set PAL_MARKET_TEST_PLUGIN and PAL_MARKET_TEST_DEPENDENCY to a published dependency fixture pair",
  );
const evidence = await mkdtemp(resolve("artifacts/public-market-"));
const profile = join(evidence, "profile");
await mkdir(join(profile, "plugin-market"), { recursive: true });
await writeFile(
  join(profile, "plugin-market/source.json"),
  JSON.stringify({
    mode: "signed",
    url: "https://retired.invalid/catalog.json",
    publicKey: "broken PEM",
    autoUpdate: false,
  }),
);
await writeFile(
  join(profile, "config.yml"),
  "version: 1\nprofiles:\n  default:\n    plugins:\n      modera.starlight-theme: { enabled: true }\n",
);
const env = {
  ...process.env,
  MODERA_DATA_DIR: profile,
  MODERA_GH_COMMAND: process.env.MODERA_MARKET_TEST_AUTH
    ? process.env.MODERA_GH_COMMAND
    : "modera-gh-must-not-exist",
  ELECTRON_RENDERER_URL: "",
};
for (const key of [
  "ELECTRON_RUN_AS_NODE",
  "MODERA_PLUGINS_DIR",
  "MODERA_DEFAULT_CONFIG",
  "MODERA_CONFIG",
  "GH_TOKEN",
  "GITHUB_TOKEN",
])
  delete env[key];
let app;
const result = {
  passed: false,
  anonymous: !process.env.MODERA_MARKET_TEST_AUTH,
};
try {
  app = await electron.launch({
    executablePath: resolve(process.argv[2]),
    args: [],
    env,
  });
  const runtimeErrors = [];
  app.process().stderr.on("data", (chunk) => {
    const message = String(chunk);
    if (
      /ReferenceError|Cannot find module|ERR_MODULE_NOT_FOUND|UnhandledPromiseRejectionWarning/.test(
        message,
      )
    )
      runtimeErrors.push(message);
  });
  const page = await app.firstWindow();
  page.on("pageerror", (error) => runtimeErrors.push(error.message));
  await expect(
    page.getByRole("textbox", { name: "消息", exact: true }),
  ).toBeEditable();
  const list = await page.evaluate(async () =>
    window.modera.plugins.list((await window.modera.projects.list()).activeId),
  );
  assert.equal(
    list.plugins.filter((p) => p.manifest.kind !== "skill").length,
    11,
  );
  assert.equal(list.errors.length, 0);
  assert.ok(!list.errors.some((e) => e.id === "composition:default"));
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: /插件/ })
    .click();
  await expect(page.locator(".extension-load-error")).toHaveCount(0);
  assert.equal(
    await page.getByRole("button", { name: "旧版签名源", exact: true }).count(),
    0,
  );
  assert.equal(
    await page.getByRole("textbox", { name: "发布公钥", exact: true }).count(),
    0,
  );
  assert.equal(
    await page
      .locator(".extension-load-error")
      .getByRole("button", { name: "移除", exact: true })
      .count(),
    0,
  );
  await page.screenshot({ path: join(evidence, "legacy-config.png") });
  const catalog = await page.evaluate(async () =>
    window.modera.plugins.market.snapshot(true),
  );
  result.count = catalog.entries.length;
  assert.ok(catalog.entries.length > 0, "Published fixture catalog required");
  result.error = catalog.error;
  assert.ok(!catalog.error, catalog.error);
  assert.equal(
    catalog.entries.filter((e) => e.repository.startsWith("modera-ai/")).length,
    catalog.entries.length,
  );
  await page.getByRole("tab", { name: "发现", exact: true }).click();
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setSize(1920, 1080),
  );
  await expect(page.locator(".market-card")).toHaveCount(
    catalog.entries.length,
  );
  assert.equal(
    await page
      .locator(".market-grid")
      .evaluate(
        (node) => getComputedStyle(node).gridTemplateColumns.split(" ").length,
      ),
    4,
  );
  await page.screenshot({ path: join(evidence, "four-column-market.png") });
  await page.getByRole("textbox", { name: /搜索/ }).fill(targetPlugin);
  await page.getByRole("button", { name: "下载安装", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText(dependencyPlugin, {
    timeout: 120000,
  });
  await page.screenshot({ path: join(evidence, "anonymous-plan.png") });
  // Slow real Chromium responses so the download and navigation states are observable.
  await app.evaluate(({ net }) => {
    const original = net.request.bind(net);
    net.request = (...args) => {
      const request = original(...args);
      request.on("response", (response) => {
        response.pause();
        setTimeout(() => response.resume(), 1500);
        response.on("data", () => {
          response.pause();
          setTimeout(() => response.resume(), 80);
        });
      });
      return request;
    };
  });
  await page
    .getByRole("button", { name: "确认安装与权限", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 3000 });
  await page.getByRole("textbox", { name: /搜索/ }).fill(dependencyPlugin);
  await expect(page.getByRole("textbox", { name: /搜索/ })).toHaveValue(
    dependencyPlugin,
  );
  await expect(page.locator(".market-install-progress")).toBeVisible({
    timeout: 10000,
  });
  await page.screenshot({ path: join(evidence, "background-install.png") });
  await page.getByRole("button", { name: "返回对话", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "消息", exact: true }),
  ).toBeEditable();
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("BACKGROUND_INSTALL_NAVIGATION_OK");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: /插件/ })
    .click();
  await page.getByRole("tab", { name: "发现", exact: true }).click();
  await page.getByRole("textbox", { name: /搜索/ }).fill(targetPlugin);
  await expect(page.locator(".market-install-progress")).toContainText(
    "安装完成",
    { timeout: 120000 },
  );
  const progress = await page.evaluate(
    async () => (await window.modera.plugins.market.snapshot()).installations,
  );
  assert.ok(
    progress.length >= 2 &&
      progress.every(
        (item) => item.phase === "completed" && item.received === item.total,
      ),
  );
  result.progress = progress;
  assert.deepEqual(runtimeErrors, []);
  result.passed = true;
  console.log(JSON.stringify({ ...result, evidence }));
} finally {
  await writeFile(
    join(evidence, "result.json"),
    JSON.stringify(result, null, 2),
  );
  if (app) await app.close();
}
