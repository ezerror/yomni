import { pluginSourceDirectory } from "../../packages/plugin-build/src/plugin-source-directory.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";

// Exercise the production renderer with isolated user data and a deterministic
// catalog. This is UI coverage, not a network download/install acceptance test.
const data = await mkdtemp(join(tmpdir(), "modera-collection-"));
await writeFile(
  join(data, "package.json"),
  JSON.stringify({
    name: "modera-collection-test",
    version: "0.1.0",
    main: "bootstrap.mjs",
  }),
);
await writeFile(
  join(data, "bootstrap.mjs"),
  `import { app } from "electron";
app.setPath("userData", process.env.MODERA_TEST_DATA);
app.on("browser-window-created", (_event, window) => { window.show = () => {}; });
await import(${JSON.stringify(pathToFileURL(resolve("out/main/index.js")).href)});`,
);
const evidence = resolve("artifacts/plugin-collection");
await mkdir(evidence, { recursive: true });
const entries = await Promise.all(
  [
    "browser",
    "filesystem",
    "terminal",
    "imagegen",
    "kanban",
    "voice-input",
    "lsp",
    "luca-stage",
    "memory",
    "interaction",
  ].map(async (name) => ({
    manifest: JSON.parse(
      await readFile(
        join(
          pluginSourceDirectory(resolve("../../plugins"), name),
          "plugin.json",
        ),
        "utf8",
      ),
    ),
    bytes: 1024,
    minHostVersion: "0.0.0",
    maxHostVersion: "99.0.0",
    platforms: ["any"],
    notes: "UI fixture",
    sha256: "0".repeat(64),
    url: "https://example.invalid/plugin.moderax",
  })),
);
let app;
try {
  const env = {
    ...process.env,
    MODERA_TEST_DATA: data,
    MODERA_DATA_DIR: "",
    ELECTRON_RENDERER_URL: "",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ args: [data], env });
  app.process().stderr?.on("data", (value) => {
    if (String(value).includes("Error")) console.error(String(value));
  });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1400, height: 900 });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await app.evaluate(({ ipcMain }, entries) => {
    const installations = [
      {
        id: entries.find((entry) => entry.manifest.banner)?.manifest.id,
        phase: "completed",
        received: 1024,
        total: 1024,
      },
    ];
    ipcMain.removeHandler("plugins:market:installation-progress");
    ipcMain.handle("plugins:market:installation-progress", () => installations);
    ipcMain.removeHandler("plugins:market:snapshot");
    ipcMain.handle("plugins:market:snapshot", () => ({
      entries,
      source: { autoUpdate: false },
      installations,
      pendingUpdates: [],
      hostVersion: "0.1.0",
      platform: "win32",
    }));
  }, entries);
  await page
    .locator(".activity-bar")
    .getByRole("button", { name: "设置", exact: true })
    .click();
  await expect(page.locator(".desktop-settings-ui")).toBeVisible();
  await expect(
    page
      .locator(".desktop-settings-ui")
      .getByRole("button", { name: "插件", exact: true }),
  ).toHaveCount(0);
  await page
    .locator(".activity-bar")
    .getByRole("button", { name: "插件", exact: true })
    .click();
  await expect(
    page.locator(".extension-list .mu-manage-item").first(),
  ).toBeVisible();
  await page
    .locator(".plugin-settings-view")
    .screenshot({ scale: "css", path: join(evidence, "installed-light.png") });
  await page.getByRole("tab", { name: "发现", exact: true }).click();
  await expect(page.locator(".mu-catalog-card")).toHaveCount(entries.length);
  await expect(page.locator(".mu-catalog-card-preview")).toHaveCount(0);
  await expect(page.locator(".market-install-progress")).toHaveCount(0);
  assert.ok(
    await page
      .locator(".mu-catalog-card")
      .evaluateAll((cards) =>
        cards.every((card) => card.getBoundingClientRect().height < 260),
      ),
    "banner must not stretch the catalog row",
  );
  await expect(
    page
      .getByRole("group", { name: "插件分类" })
      .getByRole("button", { name: "用户交互", exact: true }),
  ).toBeVisible();
  const illustrated = entries.find((entry) => entry.manifest.banner);
  assert.ok(illustrated, "fixture must include a real banner");
  await page
    .locator(".mu-catalog-card")
    .filter({ hasText: "卢卡的小屋" })
    .locator(".mu-catalog-card-open")
    .click();
  await expect(page.locator(".plugin-banner")).toBeVisible();
  await page.getByRole("button", { name: "返回目录", exact: true }).click();
  await expect(
    page.locator('.mu-catalog-card [data-icon="camera"]'),
  ).toHaveCount(1);
  await expect(page.locator('.mu-catalog-card [data-icon="mic"]')).toHaveCount(
    1,
  );
  await expect(
    page.getByRole("textbox", { name: "GitHub 仓库", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "检查更新", exact: true }),
  ).toHaveCount(0);
  await page
    .locator(".plugin-settings-view")
    .screenshot({ scale: "css", path: join(evidence, "discover-light.png") });
  await page
    .getByRole("button", { name: "从其他来源安装", exact: true })
    .click();
  await expect(
    page
      .getByRole("dialog")
      .getByRole("textbox", { name: "GitHub 仓库", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page
    .getByRole("textbox", { name: "搜索市场", exact: true })
    .fill("no-such-plugin");
  await expect(page.locator(".mu-catalog-card")).toHaveCount(0);
  await expect(
    page.getByText("没有匹配的插件，请调整搜索或分类。", { exact: true }),
  ).toBeVisible();
  await page.getByRole("textbox", { name: "搜索市场", exact: true }).fill("");
  await page
    .getByRole("group", { name: "插件分类" })
    .getByRole("button", { name: "文件", exact: true })
    .click();
  await expect(page.locator(".mu-catalog-card")).toHaveCount(
    entries.filter((e) => e.manifest.category === "files").length,
  );
  await page
    .getByRole("group", { name: "插件分类" })
    .getByRole("button", { name: "全部", exact: true })
    .click();
  await page.locator(".mu-catalog-card-open").first().focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("button", { name: "返回目录", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "返回目录", exact: true }).click();
  await page.getByRole("tab", { name: "更新", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "检查更新", exact: true }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "发现", exact: true }).click();
  await page.evaluate(() =>
    document
      .querySelectorAll(".mu-scope")
      .forEach((el) => el.setAttribute("data-theme", "dark")),
  );
  await page.screenshot({
    scale: "css",
    path: join(evidence, "discover-dark.png"),
  });
  await page.setViewportSize({ width: 720, height: 900 });
  assert.ok(
    await page
      .locator(".mu-catalog-card")
      .evaluateAll((items) =>
        items.every((el) => el.scrollWidth <= el.clientWidth + 1),
      ),
  );
  await page
    .locator(".plugin-settings-view")
    .screenshot({ scale: "css", path: join(evidence, "discover-narrow.png") });
  assert.deepEqual(errors, []);
  console.log(
    "Plugin collection UI: discovery, scope list, filters, empty state, source dialog, keyboard details and update controls passed.",
  );
  console.log(evidence);
} finally {
  await app?.close();
}
