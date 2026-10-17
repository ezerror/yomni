import { _electron as electron, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setupAdministrator } from "./account-pages.mjs";

const data = await mkdtemp(join(tmpdir(), "modera-sidebar-long-titles-"));
await mkdir(join(data, "plugins"));
const env = {
  ...process.env,
  MODERA_TEST_DATA: data,
  MODERA_PLUGINS_DIR: join(data, "plugins"),
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env,
  });
  const page = await setupAdministrator(app, await app.firstWindow(), {
    username: "long-title-test",
    password: "Long-title-test-1234",
  });
  page.setDefaultTimeout(15000);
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
    .fill(`Long project ${"title ".repeat(10)}`);
  await page.locator(".project-picker form button").click();

  const projectRow = page.locator(".project-row").filter({
    hasText: "Long project",
  });
  await expect(projectRow).toBeVisible();
  const projectId = await projectRow.evaluate(
    (row) => row.closest(".project-tree").dataset.projectId,
  );
  await page.evaluate(async (id) => {
    const created = await window.modera.conversations.create(id);
    if (!created.ok) throw Error(created.error.message);
    const updated = await window.modera.conversations.update(created.value.id, {
      title: "A long conversation title ".repeat(4),
    });
    if (!updated.ok) throw Error(updated.error.message);
    window.dispatchEvent(new Event("modera:conversations-changed"));
  }, projectId);

  const sidebarBox = await page.locator(".app-sidebar").boundingBox();
  const sidebarRight = sidebarBox.x + sidebarBox.width;
  const checkActions = async (row) => {
    await row.hover();
    const actions = row.locator(":scope > .mu-menu-trigger");
    await expect(actions).toHaveCSS("opacity", "1");
    const box = await actions.boundingBox();
    assert.ok(box.x + box.width <= sidebarRight + 1);
    await actions.click();
    await expect(actions).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
  };
  await checkActions(projectRow);
  const conversationRow = page
    .locator(`.project-tree[data-project-id="${projectId}"]`)
    .locator(".project-conversations .conversation-row")
    .filter({ hasText: "A long conversation title" });
  await expect(conversationRow).toBeVisible();
  await checkActions(conversationRow);
  console.log("Long project and conversation actions stay within the sidebar.");
} finally {
  await app?.close();
  await rm(data, { recursive: true, force: true });
}
