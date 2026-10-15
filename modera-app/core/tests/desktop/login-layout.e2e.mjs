import { _electron as electron, expect } from "@playwright/test";
import { accountPage, workspacePage } from "./account-pages.mjs";
import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const data = await mkdtemp(join(tmpdir(), "modera-login-card-"));
const artifacts = resolve("artifacts/desktop/login-card");
await mkdir(artifacts, { recursive: true });
const launch = () =>
  electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
let app = await launch();
try {
  let page = await accountPage(app);
  const firstLogin = page;
  const nativeLogin = await app.browserWindow(page);
  expect(
    await nativeLogin.evaluate((win) => ({
      bounds: win.getBounds(),
      resizable: win.isResizable(),
      maximizable: win.isMaximizable(),
      fullscreenable: win.isFullScreenable(),
    })),
  ).toMatchObject({
    bounds: { width: 420, height: 620 },
    resizable: false,
    maximizable: false,
    fullscreenable: false,
  });
  const mode = async (value) => {
    await page.evaluate((mode) => {
      const stored = JSON.parse(localStorage.getItem("modera.theme") ?? "{}");
      localStorage.setItem("modera.theme", JSON.stringify({ ...stored, mode }));
    }, value);
    await page.reload();
    await expect(page.locator(".account-login-card")).toBeVisible();
    const image = page.locator(".account-login-illustration img");
    if (await image.count()) await image.evaluate((img) => img.decode());
  };
  const fits = async () => {
    await page.locator(".account-login-fields").evaluate(async (el) => {
      await Promise.all(
        el.getAnimations().map((animation) => animation.finished),
      );
    });
    expect(
      await page.evaluate(() => {
        const card = document
          .querySelector(".account-login-card")
          .getBoundingClientRect();
        const content = document.querySelector(".account-login-content");
        return {
          fills:
            card.x === 0 &&
            card.y === 0 &&
            card.width === innerWidth &&
            card.height === innerHeight,
          horizontal: document.body.scrollWidth <= innerWidth,
          vertical: content.scrollHeight <= content.clientHeight,
        };
      }),
    ).toEqual({ fills: true, horizontal: true, vertical: true });
  };
  const login = async (password = "Login-card-1234") => {
    await page.getByLabel("用户名", { exact: true }).fill("card-test");
    await page.getByLabel("密码", { exact: true }).fill(password);
    await page.getByRole("button", { name: "登录", exact: true }).click();
  };
  await mode("light");
  await expect(page.getByRole("heading", { name: "创建管理员" })).toBeVisible();
  await expect(page.locator(".window-titlebar")).toHaveCount(0);
  await expect(page.locator(".account-login-brand")).not.toContainText(
    "Modera",
  );
  await expect(page.locator(".account-login-illustration")).toHaveCount(0);
  await expect(page.locator("form input")).toHaveCount(4);
  expect(await page.locator("form").evaluate((form) => form.noValidate)).toBe(
    true,
  );
  await fits();
  await page.screenshot({ path: join(artifacts, "setup-single-light.png") });
  await mode("dark");
  await fits();
  await page.screenshot({ path: join(artifacts, "setup-single-dark.png") });
  await mode("light");
  await page.evaluate(() => {
    window.nativeInvalidCount = 0;
    document
      .querySelector("form")
      .addEventListener("invalid", () => window.nativeInvalidCount++, true);
  });
  await page.getByRole("button", { name: "创建并进入", exact: true }).click();
  await expect(page.getByText("请输入用户名", { exact: true })).toBeVisible();
  await expect(page.getByLabel("用户名", { exact: true })).toBeFocused();
  await page.getByLabel("用户名", { exact: true }).fill("card-test");
  await page.getByLabel("密码", { exact: true }).fill("short");
  await page.getByLabel("确认密码", { exact: true }).fill("short");
  await page.getByRole("button", { name: "创建并进入", exact: true }).click();
  await expect(
    page.getByText("密码至少需要 10 个字符", { exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("密码", { exact: true })).toBeFocused();
  expect(
    await page.evaluate(() => window.modera.userAccounts.session()),
  ).toEqual({ setupRequired: true, user: null });
  expect(
    app.windows().filter((p) => p.url().endsWith("/renderer/index.html")),
  ).toHaveLength(0);
  await page.getByLabel("密码", { exact: true }).fill("Login-card-1234");
  await page.getByRole("button", { name: "显示密码", exact: true }).click();
  await expect(page.getByLabel("密码", { exact: true })).toHaveAttribute(
    "type",
    "text",
  );
  await page.getByRole("button", { name: "隐藏密码", exact: true }).click();
  await page.getByLabel("确认密码", { exact: true }).fill("1");
  const buttonBefore = await page
    .getByRole("button", { name: "创建并进入", exact: true })
    .boundingBox();
  await page.getByRole("button", { name: "创建并进入", exact: true }).click();
  await expect(
    page.getByText("两次输入的密码不一致", { exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => window.nativeInvalidCount)).toBe(0);
  await expect(page.getByLabel("密码", { exact: true })).toHaveValue(
    "Login-card-1234",
  );
  expect(
    (
      await page
        .getByRole("button", { name: "创建并进入", exact: true })
        .boundingBox()
    ).y,
  ).toBe(buttonBefore.y);
  await fits();
  await page.screenshot({ path: join(artifacts, "setup-single-error.png") });
  await page.getByLabel("确认密码", { exact: true }).fill("Login-card-1234");
  await expect(
    page.getByText("两次输入的密码不一致", { exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "创建并进入", exact: true }).click();
  page = await workspacePage(app);
  await expect.poll(() => firstLogin.isClosed()).toBe(true);
  const workspacePageBefore = page;
  expect(
    (await page.evaluate(() => window.modera.userAccounts.session())).user
      .displayName,
  ).toBe("card-test");
  const workspace = await app.browserWindow(page);
  await workspace.evaluate((win) =>
    win.setBounds({ x: 90, y: 80, width: 1100, height: 760 }),
  );
  const geometry = await workspace.evaluate((win) => win.getBounds());
  await page.evaluate(() => window.modera.userAccounts.logout());
  page = await accountPage(app);
  expect(await workspace.evaluate((win) => win.isVisible())).toBe(false);
  expect(await workspace.evaluate((win) => win.getBounds())).toEqual(geometry);
  await expect(page.getByRole("heading", { name: "欢迎回来" })).toBeVisible();
  const loginWindow = await app.browserWindow(page);
  expect(await loginWindow.evaluate((win) => win.getSize())).toEqual([
    680, 440,
  ]);
  await fits();
  await page.screenshot({ path: join(artifacts, "login-light.png") });
  await login("wrong-password");
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByLabel("密码", { exact: true })).toHaveValue(
    "wrong-password",
  );
  await fits();
  await page.screenshot({ path: join(artifacts, "login-error.png") });
  await mode("dark");
  await fits();
  await page.screenshot({ path: join(artifacts, "login-dark.png") });
  await login();
  page = await workspacePage(app);
  expect(page).toBe(workspacePageBefore);
  expect(await workspace.evaluate((win) => win.getBounds())).toEqual(geometry);
  await page.reload();
  await expect(page.locator(".window-titlebar")).toBeVisible();
  await workspace.evaluate((win) => win.maximize());
  await expect
    .poll(() => workspace.evaluate((win) => win.isMaximized()))
    .toBe(true);
  await page.evaluate(() => window.modera.userAccounts.logout());
  page = await accountPage(app);
  await login();
  page = await workspacePage(app);
  await expect
    .poll(() => workspace.evaluate((win) => win.isMaximized()))
    .toBe(true);
  await workspace.evaluate((win) => win.unmaximize());
  await expect
    .poll(() => workspace.evaluate((win) => win.getBounds()))
    .toEqual(geometry);
  await workspace.evaluate((win) => win.setFullScreen(true));
  await expect
    .poll(() => workspace.evaluate((win) => win.isFullScreen()))
    .toBe(true);
  await page.evaluate(() => window.modera.userAccounts.logout());
  page = await accountPage(app);
  await login();
  page = await workspacePage(app);
  await expect
    .poll(() => workspace.evaluate((win) => win.isFullScreen()))
    .toBe(true);
  await workspace.evaluate((win) => win.setFullScreen(false));
  await expect
    .poll(() => workspace.evaluate((win) => win.getBounds()))
    .toEqual(geometry);
  await app.close();
  app = await launch();
  page = await workspacePage(app);
  await page.evaluate(() => window.modera.userAccounts.logout());
  page = await accountPage(app);
  const closed = new Promise((resolve) => app.process().once("exit", resolve));
  await page.getByRole("button", { name: "关闭登录窗口" }).click();
  await closed;
  console.log(
    "Single-page administrator setup, inline validation without browser bubbles, preserved failed input, password visibility, themes, native window handoff, workspace geometry/maximization/fullscreen, restart and close passed.",
  );
} finally {
  await app.close();
}
