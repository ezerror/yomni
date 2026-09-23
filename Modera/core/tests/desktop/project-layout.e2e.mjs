import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";

const data = await mkdtemp(join(tmpdir(), "modera-layout-"));
const artifacts = resolve("artifacts/desktop/layout");
await mkdir(artifacts, { recursive: true });
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      MODERA_TEST_DATA: data,
      ELECTRON_RENDERER_URL: "",
    },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  await expect(page.locator(".project-select")).toHaveCount(1);
  await app.evaluate(({ dialog }, directory) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [directory],
    });
  }, data);
  await page
    .getByRole("button", { name: "新建项目（选择父目录）", exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "项目名称", exact: true })
    .fill("Sample");
  await page.locator(".project-picker form button").click();
  await expect(page.locator(".project-select")).toHaveCount(2);
  const sample = page.locator(".project-row").filter({ hasText: "Sample" });
  await sample.click({ button: "right" });
  await page
    .locator(".project-menu")
    .getByRole("button", { name: "重命名" })
    .click();
  await page
    .getByRole("textbox", { name: "项目名称", exact: true })
    .fill("Renamed");
  await page
    .getByRole("textbox", { name: "项目名称", exact: true })
    .press("Enter");
  await expect(
    page.locator(".project-select").filter({ hasText: "Renamed" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const widths = [];
  for (const [label, selector] of [
    ["通用设置", ".general-settings"],
    ["模型", ".api-settings"],
    ["插件", ".extension-manager"],
  ]) {
    await page
      .locator(".settings-nav")
      .getByRole("button", { name: label, exact: true })
      .click();
    widths.push((await page.locator(selector).boundingBox()).width);
  }
  assert.ok(
    Math.max(...widths) - Math.min(...widths) < 1,
    JSON.stringify(widths),
  );
  await expect(page.locator(".settings-workspace .topbar")).not.toContainText(
    "返回对话",
  );
  await page.screenshot({ path: join(artifacts, "settings.png") });
  await page.locator(".settings-close").click();
  await page
    .locator(".project-row")
    .filter({ hasText: "Renamed" })
    .click({ button: "right" });
  await page.screenshot({ path: join(artifacts, "project-menu.png") });
  await page
    .locator(".project-menu")
    .getByRole("button", { name: /移除/ })
    .click();
  const dialog = page.locator(".project-remove-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: /移除/ }).click();
  await expect(page.locator(".project-select")).toHaveCount(1);
  const { stat } = await import("node:fs/promises");
  assert.ok((await stat(join(data, "Sample"))).isDirectory());
  console.log(
    "Project/layout passed: list, context menu, inline rename, metadata-only removal and equal settings widths.",
  );
} finally {
  await app?.close();
  await rm(data, { recursive: true, force: true });
}
