import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const data = await mkdtemp(join(tmpdir(), "modera-long-username-"));
const username = "long_username_" + "x".repeat(50);
const screenshots = resolve("../../output/account-menu");
let app;
try {
  await mkdir(screenshots, { recursive: true });
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
  const page = await app.firstWindow();
  await page.getByLabel("用户名", { exact: true }).fill(username);
  await page.getByLabel("显示名称", { exact: true }).fill("长用户名测试");
  await page.getByLabel("密码", { exact: true }).fill("owner-password-123");
  await page.getByLabel("确认密码", { exact: true }).fill("owner-password-123");
  await page.getByRole("button", { name: "创建管理员并进入" }).click();
  await page
    .locator(".activity-bar")
    .getByRole("button", { name: "插件", exact: true })
    .click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "移到新对话下方", exact: true })
    .click();
  const label = page.locator(".account-menu-name");
  await expect(label).toHaveText(username);
  for (const [width, filename] of [
    [1400, "long-username-wide.png"],
    [800, "long-username-narrow.png"],
  ]) {
    await app.evaluate(
      ({ BrowserWindow }, width) =>
        BrowserWindow.getAllWindows()[0].setSize(width, 850),
      width,
    );
    await expect(label).toHaveCSS("text-overflow", "ellipsis");
    await expect
      .poll(() => label.evaluate((node) => node.scrollWidth > node.clientWidth))
      .toBe(true);
    const footer = page.locator(".app-sidebar-navigation-footer");
    const account = await footer
      .getByRole("button", { name: "账户菜单", exact: true })
      .boundingBox();
    const update = await footer
      .getByRole("button", { name: "应用更新", exact: true })
      .boundingBox();
    expect(account.x + account.width).toBeLessThanOrEqual(update.x + 1);
    await expect
      .poll(() =>
        footer.evaluate((node) => node.scrollWidth <= node.clientWidth),
      )
      .toBe(true);
    await footer.getByRole("button", { name: "账户菜单", exact: true }).click();
    await expect
      .poll(() =>
        page
          .getByRole("menu", { name: "账户菜单", exact: true })
          .evaluate((node) => getComputedStyle(node.parentElement).clipPath),
      )
      .toBe("none");
    await page.screenshot({ path: join(screenshots, filename) });
    await page.keyboard.press("Escape");
  }
  console.log(
    "64-character username: wide/narrow truncation, footer bounds, update button and account menu passed.",
  );
} finally {
  await app?.close();
}
