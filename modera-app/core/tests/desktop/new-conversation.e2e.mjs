import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const data = await mkdtemp(join(tmpdir(), "modera-new-conversation-"));
await mkdir(join(data, "plugins"));
const artifacts = resolve("artifacts/desktop/new-conversation");
await mkdir(artifacts, { recursive: true });
console.log("Launching isolated Electron");
const app = await electron.launch({
  timeout: 20000,
  args: ["--disable-gpu", resolve("core/tests/desktop/bootstrap.mjs")],
  env: {
    ...process.env,
    MODERA_TEST_DATA: data,
    MODERA_PLUGINS_DIR: join(data, "plugins"),
    ELECTRON_RENDERER_URL: "",
  },
});
try {
  console.log("Electron connected");
  const page = await app.firstWindow();
  console.log("Window ready");
  page.setDefaultTimeout(10000);
  await expect(page.locator(".composer-project-trigger")).toHaveText(
    "选择项目",
  );
  await expect(page.locator(".workspace")).toHaveClass(/new-conversation/);
  const bounds = await page.evaluate(() => {
    const workspace = document
      .querySelector(".workspace")
      .getBoundingClientRect();
    const header = document.querySelector(".topbar").getBoundingClientRect();
    const composer = document
      .querySelector(".composer-with-accessory")
      .getBoundingClientRect();
    return {
      delta: Math.abs(
        (composer.top + composer.bottom) / 2 -
          (header.bottom + workspace.bottom) / 2,
      ),
      width: composer.width,
    };
  });
  assert.ok(bounds.delta < 5 && bounds.width > 300, JSON.stringify(bounds));
  await page.locator(".approval-mode-menu > summary").click();
  await expect(page.locator(".approval-mode-popover")).toBeVisible();
  const approvalBounds = await page.evaluate(() => {
    const trigger = document
      .querySelector(".approval-mode-menu")
      .getBoundingClientRect();
    const popup = document
      .querySelector(".approval-mode-popover")
      .getBoundingClientRect();
    const wrapper = document.querySelector(".composer-with-accessory");
    const plus = document
      .querySelector(".composer-utility-menu")
      .getBoundingClientRect();
    return {
      delta: Math.abs(trigger.left - popup.left),
      overflow: getComputedStyle(wrapper).overflow,
      besidePlus: trigger.left >= plus.right,
      visible: popup.left >= 0 && popup.right <= innerWidth,
    };
  });
  assert.ok(
    approvalBounds.delta < 2 &&
      approvalBounds.overflow === "visible" &&
      approvalBounds.besidePlus &&
      approvalBounds.visible,
    JSON.stringify(approvalBounds),
  );
  await page.screenshot({ path: join(artifacts, "approval-unclipped.png") });
  await page.keyboard.press("Escape");
  await page.locator(".approval-mode-menu > summary").click();
  await page.locator(".topbar").click();
  await expect(page.locator(".approval-mode-menu")).not.toHaveAttribute(
    "open",
    "",
  );
  await page.locator(".composer-utility-menu > summary").click();
  await page.locator(".approval-mode-menu > summary").click();
  await expect(page.locator(".composer-utility-menu")).not.toHaveAttribute(
    "open",
    "",
  );
  await expect(page.locator(".approval-mode-menu")).toHaveAttribute("open", "");
  await page.locator(".topbar").click();
  await expect(page.locator(".approval-mode-menu")).not.toHaveAttribute(
    "open",
    "",
  );
  await app.evaluate(({ dialog }, directory) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [directory],
    });
  }, data);
  await page.evaluate(() =>
    window.modera.projects.createDirectory("Picker test"),
  );
  await page.reload();
  await page.locator(".composer-project-trigger").click();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const trigger = document
          .querySelector(".composer-project-trigger")
          .getBoundingClientRect();
        const popup = document
          .querySelector(".composer-project-popover")
          .getBoundingClientRect();
        return Math.abs(trigger.left - popup.left);
      }),
    )
    .toBeLessThan(2);
  await page
    .locator(".composer-project-options")
    .getByRole("button", { name: "Picker test", exact: true })
    .click();
  await expect(page.locator(".composer-project-trigger")).toHaveText(
    "Picker test",
  );
  await page.locator(".composer-project-trigger").click();
  await page
    .locator(".composer-project-options")
    .getByRole("button", { name: "默认项目", exact: true })
    .click();
  await expect(page.locator(".composer-project-trigger")).toHaveText(
    "默认项目",
  );
  await page.locator(".composer-project-trigger").click();
  await page.keyboard.press("Escape");
  await expect(page.locator(".composer-project-options")).not.toBeVisible();
  const imported = join(data, "Imported project");
  await mkdir(imported);
  await app.evaluate(({ dialog }, directory) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [directory],
    });
  }, imported);
  await page.locator(".composer-project-trigger").click();
  await page
    .locator(".composer-project-options")
    .getByRole("button", { name: "添加项目…", exact: true })
    .click();
  await expect(page.locator(".composer-project-trigger")).toHaveText(
    "Imported project",
  );
  const importedId = await page.evaluate(
    async () => (await window.modera.projects.list()).activeId,
  );
  await page.locator(".composer-project-trigger").click();
  await page
    .locator(".composer-project-options")
    .getByRole("button", { name: "默认项目", exact: true })
    .click();
  await expect(page.locator(".composer-project-trigger")).toHaveText(
    "默认项目",
  );
  await page.screenshot({ path: join(artifacts, "centered.png") });
  const result = await page.evaluate(() =>
    window.modera.conversations.create("default"),
  );
  assert.ok(result.ok);
  const conversation = result.value;
  conversation.id = randomUUID();
  conversation.messages = [
    {
      id: "fixture-message",
      role: "user",
      content: "Layout fixture",
      createdAt: new Date().toISOString(),
    },
  ];
  await mkdir(join(data, "sessions", "conversations"), { recursive: true });
  await writeFile(
    join(data, "sessions", "conversations", `${conversation.id}.json`),
    JSON.stringify(conversation),
  );
  await writeFile(
    join(data, "sessions", "index.json"),
    JSON.stringify([{ ...conversation, messageCount: 1 }]),
  );
  const retained = {
    ...conversation,
    id: randomUUID(),
    projectId: importedId,
    archived: true,
  };
  const retainedPath = join(
    data,
    "sessions",
    "conversations",
    `${retained.id}.json`,
  );
  await writeFile(retainedPath, JSON.stringify(retained));
  await writeFile(
    join(data, "sessions", "index.json"),
    JSON.stringify([conversation, retained]),
  );
  const removed = await page.evaluate(
    (id) => window.modera.projects.remove(id),
    importedId,
  );
  assert.ok(removed.ok, JSON.stringify(removed));
  assert.deepEqual(JSON.parse(await readFile(retainedPath, "utf8")), retained);
  assert.ok(
    !(await page.evaluate(() => window.modera.projects.list())).items.some(
      (project) => project.id === importedId,
    ),
  );
  await page.reload();
  await page.locator(".conversation").first().click();
  await expect(page.locator(".workspace")).not.toHaveClass(/new-conversation/);
  await expect(page.locator(".composer-project-trigger")).toHaveCount(0);
  await expect(page.locator(".messages")).toBeVisible();
  await page.locator(".conversation").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "删除", exact: true }).click();
  const deleteDialog = page.getByRole("dialog", { name: "删除", exact: true });
  await expect(deleteDialog).toBeVisible();
  await expect(
    deleteDialog.getByRole("button", { name: "删除", exact: true }),
  ).toBeVisible();
  await deleteDialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(deleteDialog).not.toBeVisible();
  await expect(page.locator(".conversation").first()).toBeVisible();
  await page
    .getByRole("button", { name: "新对话", exact: true })
    .first()
    .click();
  await expect(page.locator(".workspace")).toHaveClass(/new-conversation/);
  console.log(
    "PASS: centered welcome/composer, project switching, Escape dismissal, existing-chat layout and new-chat reset",
  );
} finally {
  await app.close();
}
