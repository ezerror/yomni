import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const data = await mkdtemp(join(tmpdir(), "modera-new-chat-focus-"));
const artifacts = resolve("artifacts/desktop/new-conversation-focus");
await mkdir(artifacts, { recursive: true });
const fixtures = ["Focus conversation A", "Focus conversation B"].map(
  (title) => ({
    id: randomUUID(),
    projectId: "independent",
    title,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    messages: [
      {
        id: randomUUID(),
        role: "user",
        content: "Saved conversation fixture",
        createdAt: new Date().toISOString(),
      },
    ],
  }),
);
await mkdir(join(data, "sessions", "conversations"), { recursive: true });
for (const fixture of fixtures) {
  await writeFile(
    join(data, "sessions", "conversations", `${fixture.id}.json`),
    JSON.stringify(fixture),
  );
}
await writeFile(
  join(data, "sessions", "index.json"),
  JSON.stringify(fixtures.map((fixture) => ({ ...fixture, messageCount: 1 }))),
);
const app = await electron.launch({
  args: [resolve("core/tests/desktop/bootstrap.mjs")],
  env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  await page
    .getByRole("textbox", { name: "用户名", exact: true })
    .fill("focus-test");
  await page.getByLabel("显示名称", { exact: true }).fill("Focus test");
  await page
    .getByRole("textbox", { name: "密码", exact: true })
    .fill("Focus-test-1234");
  await page
    .getByRole("textbox", { name: "确认密码", exact: true })
    .fill("Focus-test-1234");
  await page.getByRole("button", { name: "创建管理员并进入" }).click();
  const input = page.locator(".composer textarea");
  const typeWithoutClick = async (text) => {
    await expect(input).toBeFocused();
    await page.keyboard.type(text, { delay: 30 });
    await expect(input).toHaveValue(text);
  };
  await expect(input).toBeFocused();
  await page.locator(".app-sidebar-new").click();
  await typeWithoutClick("sidebar draft");
  await page.locator(".app-sidebar-new").click();
  await typeWithoutClick("repeated draft");
  await page.locator(".recent-new-conversation").click();
  await typeWithoutClick("independent draft");
  await page.keyboard.press("Control+n");
  await typeWithoutClick("shortcut draft");
  await page.getByRole("button", { name: "文件", exact: true }).click();
  await page.getByRole("menuitem", { name: /新对话/ }).click();
  await typeWithoutClick("menu draft");

  await app.evaluate(({ dialog }, directory) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [directory],
    });
  }, data);
  await page.evaluate(() =>
    window.modera.projects.createDirectory("Focus test"),
  );
  await page.reload();
  await page.locator(".project-new").last().click();
  await expect(page.locator(".composer-project-trigger")).toHaveText(
    "Focus test",
  );
  await typeWithoutClick("project draft");
  await page.mouse.move(1000, 100);
  await page.screenshot({ path: join(artifacts, "project-draft-focused.png") });

  // Ordinary UI updates must leave focus on the control the user selected.
  await page.locator(".model-menu-trigger").click();
  await expect(input).not.toBeFocused();
  await page.screenshot({
    path: join(artifacts, "model-menu-retains-focus.png"),
  });
  await page.keyboard.press("Escape");
  const first = page
    .locator(".conversation")
    .filter({ hasText: fixtures[0].title });
  const second = page
    .locator(".conversation")
    .filter({ hasText: fixtures[1].title });
  await first.click();
  await typeWithoutClick("conversation A draft");
  await second.click();
  await typeWithoutClick("conversation B draft");
  await first.click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("conversation A draft");
  await page.keyboard.press("End");
  await page.keyboard.type(" restored");
  await expect(input).toHaveValue("conversation A draft restored");
  await first.click();
  await expect(input).toBeFocused();
  await page.screenshot({
    path: join(artifacts, "selected-conversation-focused.png"),
  });
  await page.locator(".model-menu-trigger").click();
  await expect(input).not.toBeFocused();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "批准模式", exact: true }).click();
  await page.locator('.approval-mode-popover button[data-mode="full"]').click();
  const confirmation = page.getByRole("dialog", {
    name: "要开启完全访问权限吗？",
  });
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.locator(".approval-mode-menu")).toHaveAttribute(
    "data-mode",
    "ask",
  );
  await page.getByRole("button", { name: "批准模式", exact: true }).click();
  await page.locator('.approval-mode-popover button[data-mode="full"]').click();
  await confirmation.getByRole("button", { name: "确认", exact: true }).click();
  await expect(page.locator(".approval-mode-menu")).toHaveAttribute(
    "data-mode",
    "full",
  );
  await page.evaluate(() => {
    window.observedApprovalModes = [];
    const sample = () => {
      const menu = document.querySelector(".approval-mode-menu");
      if (menu)
        window.observedApprovalModes.push(menu.getAttribute("data-mode"));
    };
    window.approvalObserver = new MutationObserver(sample);
    window.approvalObserver.observe(document.querySelector(".workspace"), {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-mode"],
    });
    sample();
  });
  await second.click();
  await expect(input).toBeFocused();
  await first.click();
  await expect(input).toBeFocused();
  await page.locator(".app-sidebar-new").click();
  await expect(input).toBeFocused();
  await second.click();
  await expect(input).toBeFocused();
  await expect(page.locator(".approval-mode-menu")).toHaveAttribute(
    "data-mode",
    "full",
  );
  const observedModes = await page.evaluate(() => {
    window.approvalObserver.disconnect();
    return [...new Set(window.observedApprovalModes)];
  });
  expect(observedModes).toEqual(["full"]);
  await page.screenshot({ path: join(artifacts, "full-access-stable.png") });
  console.log(
    `PASS: new drafts and selected conversations accept typing without a click; cached drafts survive switching; active clicks focus again; menus retain focus; full access remains stable across switches and still requires confirmation. Screenshots: ${artifacts}`,
  );
} finally {
  await app.close();
}
