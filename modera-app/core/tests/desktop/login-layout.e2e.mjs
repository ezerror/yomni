import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const data = await mkdtemp(join(tmpdir(), "modera-login-layout-"));
const artifacts = resolve("artifacts/desktop/login-layout");
await mkdir(artifacts, { recursive: true });
const app = await electron.launch({
  args: [resolve("core/tests/desktop/bootstrap.mjs")],
  env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  const window = await app.browserWindow(page);
  const bounds = () => window.evaluate((win) => win.getBounds());
  const mode = async (value) => {
    await page.evaluate((mode) => {
      const stored = JSON.parse(localStorage.getItem("modera.theme") ?? "{}");
      localStorage.setItem("modera.theme", JSON.stringify({ ...stored, mode }));
    }, value);
    await page.reload();
    await expect(page.locator(".account-login-card")).toBeVisible();
    await page
      .locator(".account-login-illustration img")
      .evaluate((img) => img.decode());
  };
  const noOverflow = async () => {
    await expect
      .poll(async () => page.evaluate(() => innerWidth))
      .toBe((await bounds()).width);
    expect(
      await page.evaluate(() => document.body.scrollWidth <= innerWidth),
    ).toBe(true);
    const content = page.locator(".account-login-content");
    expect(
      await content.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
  };
  const login = async (password = "Login-layout-1234") => {
    await page.getByLabel("用户名", { exact: true }).fill("layout-test");
    await page.getByLabel("密码", { exact: true }).fill(password);
    await page.getByRole("button", { name: "登录", exact: true }).click();
  };
  await expect(
    page.getByRole("heading", { name: "设置管理员账户" }),
  ).toBeVisible();
  await expect(page.locator(".window-titlebar")).toHaveCount(0);
  await expect.poll(async () => (await bounds()).width).toBe(800);
  await expect.poll(async () => (await bounds()).height).toBe(640);
  await mode("light");
  await noOverflow();
  expect(
    await page
      .locator(".account-login-content")
      .evaluate((el) => el.scrollHeight <= el.clientHeight),
  ).toBe(true);
  await page.screenshot({ path: join(artifacts, "setup-light.png") });
  await page.getByLabel("用户名", { exact: true }).fill("layout-test");
  await page.getByLabel("显示名称", { exact: true }).fill("Modera");
  await page.getByLabel("密码", { exact: true }).fill("Login-layout-1234");
  await page.getByLabel("确认密码", { exact: true }).fill("different-password");
  await page.getByRole("button", { name: "创建管理员并进入" }).click();
  await expect(page.getByRole("alert")).toHaveText("两次密码不一致");
  await page.getByLabel("确认密码", { exact: true }).fill("Login-layout-1234");
  await page.getByRole("button", { name: "创建管理员并进入" }).click();
  await expect(page.locator(".window-titlebar")).toBeVisible();
  await expect.poll(async () => (await bounds()).width).toBeGreaterThan(800);
  await window.evaluate((win) =>
    win.setBounds({ x: 90, y: 80, width: 1100, height: 760 }),
  );
  const workspace = await bounds();
  await page.evaluate(() => window.modera.userAccounts.logout());
  await expect(page.getByRole("heading", { name: "欢迎回来" })).toBeVisible();
  await expect(page.locator(".window-titlebar")).toHaveCount(0);
  await expect.poll(async () => (await bounds()).height).toBe(560);
  await noOverflow();
  await page.screenshot({ path: join(artifacts, "login-light.png") });
  await login("wrong-password");
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "登录", exact: true }),
  ).toBeEnabled();
  await page.screenshot({ path: join(artifacts, "login-error.png") });
  await mode("dark");
  await page.screenshot({ path: join(artifacts, "login-dark.png") });
  await window.evaluate((win) => win.maximize());
  await expect
    .poll(() => window.evaluate((win) => win.isMaximized()))
    .toBe(true);
  await login();
  await expect(page.locator(".window-titlebar")).toBeVisible();
  await expect
    .poll(() => window.evaluate((win) => win.isMaximized()))
    .toBe(false);
  await expect.poll(bounds).toEqual(workspace);
  await page.reload();
  await expect(page.locator(".window-titlebar")).toBeVisible();
  await expect.poll(bounds).toEqual(workspace);
  await window.evaluate((win) => win.maximize());
  await expect
    .poll(() => window.evaluate((win) => win.isMaximized()))
    .toBe(true);
  await page.evaluate(() => window.modera.userAccounts.logout());
  await expect(page.locator(".account-login")).toBeVisible();
  await expect
    .poll(() => window.evaluate((win) => win.isMaximized()))
    .toBe(false);
  await expect.poll(async () => (await bounds()).width).toBe(800);
  await window.evaluate((win) => win.setSize(640, 480));
  await noOverflow();
  await expect(page.locator(".account-login-illustration")).toBeHidden();
  await page.screenshot({ path: join(artifacts, "login-small.png") });
  await login();
  await expect(page.locator(".window-titlebar")).toBeVisible();
  await expect
    .poll(() => window.evaluate((win) => win.isMaximized()))
    .toBe(true);
  await window.evaluate((win) => win.unmaximize());
  await expect.poll(bounds).toEqual(workspace);
  await window.evaluate((win) => win.setFullScreen(true));
  await expect
    .poll(() => window.evaluate((win) => win.isFullScreen()))
    .toBe(true);
  await page.evaluate(() => window.modera.userAccounts.logout());
  await expect(page.locator(".account-login")).toBeVisible();
  await expect
    .poll(() => window.evaluate((win) => win.isFullScreen()))
    .toBe(false);
  await login();
  await expect(page.locator(".window-titlebar")).toBeVisible();
  await expect
    .poll(() => window.evaluate((win) => win.isFullScreen()))
    .toBe(true);
  await window.evaluate((win) => win.setFullScreen(false));
  await expect.poll(bounds).toEqual(workspace);
  console.log(
    "Login/setup layout, error handling, themes, compact sizing, workspace restoration and maximization passed.",
  );
} finally {
  await app.close();
}
