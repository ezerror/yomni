import { expect } from "@playwright/test";

async function findPage(app, account) {
  const matches = () =>
    app
      .windows()
      .filter(
        (page) =>
          !page.isClosed() &&
          (account
            ? page.url().endsWith("#account")
            : page.url().endsWith("/renderer/index.html")),
      );
  await expect.poll(() => matches().length).toBeGreaterThan(0);
  const page = matches()[0];
  page.setDefaultTimeout(10000);
  await expect(
    page.locator(account ? ".account-login-card" : ".window-titlebar"),
  ).toBeVisible();
  return page;
}
export const accountPage = (app) => findPage(app, true);
export const workspacePage = (app) => findPage(app, false);

export async function setupAdministrator(
  app,
  page,
  { username, displayName, password },
) {
  await page.getByLabel("用户名", { exact: true }).fill(username);
  if (displayName)
    await page
      .getByLabel("显示名称（选填）", { exact: true })
      .fill(displayName);
  await page.getByRole("button", { name: "继续", exact: true }).click();
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByLabel("确认密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "创建并进入", exact: true }).click();
  return workspacePage(app);
}
