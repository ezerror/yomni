import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const data = await mkdtemp(join(tmpdir(), "modera-new-chat-focus-"));
const artifacts = resolve("artifacts/desktop/new-conversation-focus");
await mkdir(artifacts, { recursive: true });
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
  console.log(
    `PASS: sidebar, repeated, independent, shortcut, menu and cross-project drafts accept typing without a click; model menu retains focus. Screenshots: ${artifacts}`,
  );
} finally {
  await app.close();
}
