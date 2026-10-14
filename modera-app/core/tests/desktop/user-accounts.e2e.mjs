import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const data = await mkdtemp(join(tmpdir(), "modera-user-ui-"));
let app;
const launch = () =>
  electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
const login = async (page, username, password) => {
  await page.getByLabel("用户名", { exact: true }).fill(username);
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "账户菜单", exact: true }),
  ).toBeVisible();
};
const settings = async (page) => {
  await page.getByRole("button", { name: "账户菜单", exact: true }).click();
  await page.getByRole("menuitem", { name: /^设置/ }).click();
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: "用户账户", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "用户账户", exact: true }),
  ).toBeVisible();
};
try {
  app = await launch();
  let page = await app.firstWindow();
  await expect(
    page.getByRole("heading", { name: "设置管理员账户" }),
  ).toBeVisible();
  const locked = await page.evaluate(() =>
    window.modera.projects.list().then(
      () => false,
      () => true,
    ),
  );
  expect(locked).toBe(true);
  await page.getByLabel("用户名", { exact: true }).fill("owner");
  await page.getByLabel("显示名称", { exact: true }).fill("管理员");
  await page.getByLabel("密码", { exact: true }).fill("owner-password-123");
  await page.getByLabel("确认密码", { exact: true }).fill("owner-password-123");
  await page.getByRole("button", { name: "创建管理员并进入" }).click();
  await settings(page);
  await page.getByRole("button", { name: "创建账户", exact: true }).click();
  await page.getByLabel("用户名", { exact: true }).fill("member");
  await page.getByLabel("显示名称", { exact: true }).fill("成员");
  await page
    .getByLabel("初始密码", { exact: true })
    .fill("member-password-123");
  await page.getByRole("button", { name: "保存账户" }).click();
  await expect(page.getByRole("button", { name: "管理 member" })).toBeVisible();
  await page.getByRole("button", { name: "管理 member" }).click();
  await page.getByLabel("停用账户").check();
  await page.getByRole("button", { name: "保存账户" }).click();
  await expect(page.getByText("member · 普通用户 · 已停用")).toBeVisible();
  await page.getByRole("button", { name: "管理 member" }).click();
  await page.getByLabel("停用账户").uncheck();
  await page.getByRole("button", { name: "保存账户" }).click();
  await expect(page.getByText("member · 普通用户 · 已启用")).toBeVisible();
  const screenshots = resolve("../../output/user-accounts");
  await mkdir(screenshots, { recursive: true });
  await page.screenshot({ path: join(screenshots, "accounts-light.png") });
  await page.getByRole("button", { name: "退出登录", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "登录 Modera" }),
  ).toBeVisible();
  expect(
    await page.evaluate(() =>
      window.modera.projects.list().then(
        () => false,
        () => true,
      ),
    ),
  ).toBe(true);
  await login(page, "member", "member-password-123");
  await settings(page);
  await expect(
    page.getByRole("button", { name: "创建账户", exact: true }),
  ).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      window.modera.userAccounts.list().then(
        () => false,
        () => true,
      ),
    ),
  ).toBe(true);
  await page
    .getByLabel("当前密码", { exact: true })
    .fill("member-password-123");
  await page.getByLabel("新密码", { exact: true }).fill("changed-password-123");
  await page
    .getByLabel("确认新密码", { exact: true })
    .fill("changed-password-123");
  await page.getByRole("button", { name: "修改密码并重新登录" }).click();
  await expect(
    page.getByRole("heading", { name: "登录 Modera" }),
  ).toBeVisible();
  await login(page, "member", "changed-password-123");
  await app.close();
  app = await launch();
  page = await app.firstWindow();
  await expect(
    page.getByRole("button", { name: "账户菜单", exact: true }),
  ).toBeVisible();
  expect(
    (await page.evaluate(() => window.modera.userAccounts.session())).user
      .username,
  ).toBe("member");
  await settings(page);
  await page.getByRole("button", { name: "退出登录", exact: true }).click();
  await app.close();
  app = await launch();
  page = await app.firstWindow();
  await expect(
    page.getByRole("heading", { name: "登录 Modera" }),
  ).toBeVisible();
  await page.screenshot({ path: join(screenshots, "login-light.png") });
  await login(page, "owner", "owner-password-123");
  await settings(page);
  await page.getByRole("button", { name: "管理 member" }).click();
  await page.evaluate(() => {
    const preferences = JSON.parse(
      localStorage.getItem("modera.theme") ?? "{}",
    );
    localStorage.setItem(
      "modera.theme",
      JSON.stringify({ ...preferences, mode: "dark" }),
    );
  });
  await page.reload();
  await settings(page);
  await page.getByRole("button", { name: "管理 member" }).click();
  await page.screenshot({ path: join(screenshots, "accounts-dark.png") });
  await page.getByLabel("重置密码", { exact: true }).fill("reset-password-123");
  await page.getByRole("button", { name: "保存新密码并解除登录锁定" }).click();
  await expect(page.getByRole("status")).toHaveText("已保存");
  await page.getByRole("button", { name: "退出登录", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "登录 Modera" }),
  ).toBeVisible();
  await page.screenshot({ path: join(screenshots, "login-dark.png") });
  await login(page, "member", "reset-password-123");
  console.log(
    "Account management, restart session restoration, persistent sign-out and password revocation passed.",
  );
} finally {
  await app?.close();
}
