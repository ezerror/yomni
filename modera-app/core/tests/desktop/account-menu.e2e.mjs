import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const data = await mkdtemp(join(tmpdir(), "modera-account-menu-"));
let app;
const launch = () =>
  electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
try {
  app = await launch();
  let page = await app.firstWindow();
  await page.getByLabel("用户名", { exact: true }).fill("owner");
  await page.getByLabel("显示名称", { exact: true }).fill("测试用户");
  await page.getByLabel("密码", { exact: true }).fill("owner-password-123");
  await page.getByLabel("确认密码", { exact: true }).fill("owner-password-123");
  await page.getByRole("button", { name: "创建管理员并进入" }).click();
  const menu = page.getByRole("button", { name: "账户菜单", exact: true });
  await expect(menu).toBeVisible();
  await expect(menu.locator(".user-avatar svg")).toBeVisible();
  await expect(menu.locator(".user-avatar")).toHaveCSS("width", "24px");
  await expect(menu).toHaveCSS("width", "36px");
  await app.evaluate(({ dialog }, pluginPath) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [pluginPath],
    });
    dialog.showMessageBox = async () => ({
      response: 1,
      checkboxChecked: false,
    });
  }, resolve("../../plugins/plugin-pets"));
  const enabledResult = await page.evaluate(async () => {
    const imported = await window.modera.plugins.importDirectory();
    if (!imported.ok) return imported;
    const ticket = await window.modera.plugins.prepareEnable(
      "modera.pets",
      null,
      true,
    );
    if (!ticket.ok) return ticket;
    return window.modera.plugins.setEnabled(
      "modera.pets",
      null,
      true,
      ticket.value.token,
    );
  });
  expect(enabledResult.ok).toBe(true);
  const screenshots = resolve("../../output/account-menu");
  await mkdir(screenshots, { recursive: true });
  await expect(page.locator(".activity-bar")).toBeVisible();
  await expect(
    page
      .locator(".activity-bar")
      .getByRole("button", { name: "插件", exact: true }),
  ).toBeVisible();
  await page
    .locator(".activity-bar")
    .getByRole("button", { name: "插件", exact: true })
    .click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "移到新对话下方", exact: true })
    .click();
  await expect(page.locator(".activity-bar")).toHaveCount(0);
  await expect(
    page
      .locator(".app-sidebar-workbenches")
      .getByRole("button", { name: "插件", exact: true }),
  ).toBeVisible();
  await expect(
    page
      .locator(".app-sidebar-navigation-footer")
      .getByRole("button", { name: "账户菜单", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "应用更新", exact: true }),
  ).toHaveCount(1);
  const footer = page.locator(".app-sidebar-navigation-footer");
  await expect(footer.locator(".account-menu-name")).toHaveText("owner");
  const footerMenu = await menu.boundingBox();
  const footerUpdate = await footer
    .getByRole("button", { name: "应用更新", exact: true })
    .boundingBox();
  expect(footerMenu.width).toBeGreaterThan(100);
  expect(footerMenu.x + footerMenu.width).toBeLessThanOrEqual(
    footerUpdate.x + 1,
  );
  await page.screenshot({ path: join(screenshots, "merged-footer.png") });
  await page
    .locator(".app-sidebar-workbenches")
    .getByRole("button", { name: "插件", exact: true })
    .click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "移回左侧按钮栏", exact: true })
    .click();
  await expect(page.locator(".activity-bar")).toBeVisible();
  await expect(
    page
      .locator(".activity-bar-footer")
      .getByRole("button", { name: "账户菜单", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "应用更新", exact: true }),
  ).toHaveCount(1);
  await menu.click();
  await expect(page.getByRole("menuitem", { name: /^设置/ })).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "显示宠物", exact: true }),
  ).toBeVisible();
  await expect
    .poll(() =>
      page
        .getByRole("menu", { name: "账户菜单", exact: true })
        .evaluate((node) => getComputedStyle(node.parentElement).clipPath),
    )
    .toBe("none");
  const triggerBounds = await menu.boundingBox();
  const popupBounds = await page
    .getByRole("menu", { name: "账户菜单", exact: true })
    .boundingBox();
  expect(Math.abs(popupBounds.x - triggerBounds.x)).toBeLessThanOrEqual(8);
  expect(
    Math.abs(triggerBounds.y - popupBounds.y - popupBounds.height - 6),
  ).toBeLessThanOrEqual(2);
  await expect(page.locator(".account-menu-profile")).toHaveCount(0);
  await page.screenshot({ path: join(screenshots, "profile-menu.png") });
  await page.getByRole("menuitem", { name: "外观", exact: true }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(
    page.getByRole("menuitem", { name: "语言", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(
    page.getByRole("menuitem", { name: "简体中文", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(
    page.getByRole("menuitem", { name: "语言", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(
    page.getByRole("menuitem", { name: "外观", exact: true }),
  ).toBeFocused();
  await page.getByRole("menuitem", { name: "外观", exact: true }).hover();
  await page.getByRole("menuitem", { name: "明暗模式", exact: true }).hover();
  await page.screenshot({ path: join(screenshots, "appearance-menu.png") });
  await page.getByRole("menuitem", { name: "深色", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await menu.click();
  await page.getByRole("menuitem", { name: "外观", exact: true }).hover();
  await page.getByRole("menuitem", { name: "内容宽度", exact: true }).hover();
  await page.getByRole("menuitem", { name: "1000 px", exact: true }).click();
  expect(
    await page.evaluate(
      () =>
        JSON.parse(localStorage.getItem("modera.theme")).darkAppearance
          .conversationWidth,
    ),
  ).toBe(1000);
  await menu.click();
  await page.getByRole("menuitem", { name: /^设置/ }).click();
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: "用户账户", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "用户账户", exact: true }),
  ).toBeVisible();
  const png = process.env.MODERA_TEST_AVATAR_WEBP || join(data, "avatar.webp");
  if (!process.env.MODERA_TEST_AVATAR_WEBP) {
    const encoded = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 16;
      canvas.getContext("2d").fillRect(0, 0, 16, 16);
      return canvas.toDataURL("image/webp").split(",")[1];
    });
    await writeFile(png, Buffer.from(encoded, "base64"));
  }
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [file],
    });
  }, png);
  await page.getByRole("button", { name: "编辑头像", exact: true }).click();
  await expect(menu.locator("img")).toBeVisible();
  const avatar = await page.evaluate(() =>
    window.modera.userAccounts.session(),
  );
  expect(avatar.user.avatar).toMatch(/^data:image\/png;base64,/);
  await app.close();
  app = await launch();
  page = await app.firstWindow();
  await expect(
    page.getByRole("button", { name: "账户菜单", exact: true }).locator("img"),
  ).toBeVisible();
  const currentMenu = page.getByRole("button", {
    name: "账户菜单",
    exact: true,
  });
  await currentMenu.click();
  await expect
    .poll(() =>
      page
        .getByRole("menu", { name: "账户菜单", exact: true })
        .evaluate((node) => getComputedStyle(node.parentElement).clipPath),
    )
    .toBe("none");
  await page.screenshot({
    path: join(screenshots, "uploaded-avatar-menu.png"),
  });
  await page.keyboard.press("Escape");
  await page
    .locator(".activity-bar")
    .getByRole("button", { name: "插件", exact: true })
    .click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "移到新对话下方", exact: true })
    .click();
  await expect(page.locator(".account-menu-name")).toHaveText("owner");
  await page.screenshot({
    path: join(screenshots, "uploaded-merged-footer.png"),
  });
  await page
    .locator(".app-sidebar-workbenches")
    .getByRole("button", { name: "插件", exact: true })
    .click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "移回左侧按钮栏", exact: true })
    .click();
  await currentMenu.click();
  await page.getByRole("menuitem", { name: /^设置/ }).click();
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: "用户账户", exact: true })
    .click();
  await page.getByRole("button", { name: "恢复默认头像", exact: true }).click();
  await expect(currentMenu.locator(".user-avatar svg")).toBeVisible();
  const project = await page.evaluate(() => window.modera.projects.list());
  await page.evaluate(
    (projectId) => window.modera.plugins.setEnabled("modera.pets", null, false),
    project.activeId,
  );
  await currentMenu.click();
  await expect(
    page.getByRole("menuitem", { name: "显示宠物", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("menuitem", { name: "退出登录", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "登录 Modera" }),
  ).toBeVisible();
  console.log(
    "Default/uploaded avatar, persistence, activity rail/merged sidebar modes, nested appearance menu, plugin disposal and sign-out passed.",
  );
} finally {
  await app?.close();
}
