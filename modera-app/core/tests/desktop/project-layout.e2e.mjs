import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";

const data = await mkdtemp(join(tmpdir(), "modera-layout-"));
await mkdir(join(data, "plugins"));
const env = {
  ...process.env,
  MODERA_TEST_DATA: data,
  MODERA_PLUGINS_DIR: join(data, "plugins"),
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
const artifacts = resolve("artifacts/desktop/layout");
await mkdir(artifacts, { recursive: true });
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env,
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
  await page.getByRole("button", { name: "添加项目…", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "新建项目（选择父目录）", exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "项目名称", exact: true })
    .fill("Sample");
  await page.locator(".project-picker form button").click();
  await expect(page.locator(".project-select")).toHaveCount(2);
  await expect(
    page.locator(".project-select").filter({ hasText: "Sample" }),
  ).toHaveAttribute("aria-expanded", "true");
  const removedProjectId = await page.evaluate(
    async () => (await window.modera.projects.list()).activeId,
  );
  assert.notEqual(removedProjectId, "independent");
  await app.evaluate(({ dialog }) => {
    dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
  });
  await page.getByRole("button", { name: "添加项目…", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "导入已有文件夹", exact: true })
    .click();
  await expect(
    page.locator(".project-select").filter({ hasText: "Sample" }),
  ).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(".project-select")).toHaveCount(2);
  await page.evaluate((id) => {
    localStorage.setItem(
      `modera.composer.draft.v1:${encodeURIComponent(id)}:new`,
      JSON.stringify({ input: "discard me", attachments: [] }),
    );
    localStorage.setItem(
      `modera.composer.draft.v1:${encodeURIComponent(id)}:session`,
      JSON.stringify({ input: "discard this too", attachments: [] }),
    );
    localStorage.setItem(
      "modera.composer.draft.v1:default:new",
      JSON.stringify({ input: "keep me", attachments: [] }),
    );
  }, removedProjectId);
  const sample = page.locator(".project-row").filter({ hasText: "Sample" });
  await sample.click({ button: "right" });
  await page.getByRole("menuitem", { name: "重命名" }).click();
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
  for (const label of ["通用设置", "模型", "插件"]) {
    await page
      .locator(".settings-nav")
      .getByRole("button", { name: label, exact: true })
      .click();
    widths.push((await page.locator(".settings-content").boundingBox()).width);
  }
  assert.ok(
    Math.max(...widths) - Math.min(...widths) < 1,
    JSON.stringify(widths),
  );
  await expect(page.getByRole("button", { name: "返回对话" })).toBeVisible();
  await page.screenshot({ path: join(artifacts, "settings.png") });
  await page.getByRole("button", { name: "返回对话" }).click();
  await page
    .locator(".project-row")
    .filter({ hasText: "Renamed" })
    .click({ button: "right" });
  await page.screenshot({ path: join(artifacts, "project-menu.png") });
  await page.getByRole("menuitem", { name: /移除/ }).click();
  const dialog = page.locator(".project-remove-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: /移除/ }).click();
  await expect(page.locator(".project-select")).toHaveCount(1);
  const remainingDrafts = await page.evaluate(
    (id) => ({
      removedNew: localStorage.getItem(
        `modera.composer.draft.v1:${encodeURIComponent(id)}:new`,
      ),
      removedSession: localStorage.getItem(
        `modera.composer.draft.v1:${encodeURIComponent(id)}:session`,
      ),
      defaultNew: localStorage.getItem("modera.composer.draft.v1:default:new"),
    }),
    removedProjectId,
  );
  assert.equal(remainingDrafts.removedNew, null);
  assert.equal(remainingDrafts.removedSession, null);
  assert.ok(remainingDrafts.defaultNew);
  const { stat } = await import("node:fs/promises");
  assert.ok((await stat(join(data, "Sample"))).isDirectory());
  console.log(
    "Project/layout passed: list, context menu, inline rename, metadata-only removal and equal settings widths.",
  );
} finally {
  await app?.close();
  await rm(data, { recursive: true, force: true });
}
