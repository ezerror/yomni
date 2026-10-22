import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { accountPage, setupAdministrator } from "./account-pages.mjs";
const data = await mkdtemp(join(tmpdir(), "pal-theme-"));
const env = {
  ...process.env,
  MODERA_TEST_DATA: data,
  ELECTRON_RENDERER_URL: "",
};
env.MODERA_PLUGINS_DIR = await prepareBundledPlugins();
env.MODERA_TRUSTED_CORE_PLUGINS_DIR = env.MODERA_PLUGINS_DIR;
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({
  args: [resolve("core/tests/desktop/bootstrap.mjs")],
  env,
});
try {
  const page = await setupAdministrator(app, await accountPage(app), {
    username: "themetest",
    password: "Theme-test-123!",
  });
  const enabled = await page.evaluate(async () => {
    const plan = await window.modera.plugins.prepareEnable(
      "pal.terminal",
      null,
      true,
    );
    if (!plan.ok) return plan;
    return window.modera.plugins.setEnabled(
      "pal.terminal",
      null,
      true,
      plan.value.token,
    );
  });
  expect(enabled).toMatchObject({ ok: true });
  await page.getByRole("button", { name: "账户菜单", exact: true }).click();
  await page.getByRole("menuitem", { name: /^设置/ }).click();
  await page.getByRole("button", { name: "终端设置", exact: true }).click();
  let guest;
  await expect
    .poll(async () => {
      guest = await app.evaluate(
        ({ webContents, BrowserWindow }) =>
          webContents
            .getAllWebContents()
            .find(
              (w) =>
                w.getURL().includes("settings.html") &&
                BrowserWindow.getAllWindows().some((parent) =>
                  parent.contentView.children.some(
                    (v) => v.webContents === w && v.getVisible(),
                  ),
                ),
            )?.id,
      );
      return !!guest;
    })
    .toBe(true);
  const read = (code) =>
    app.evaluate(
      ({ webContents }, { guest, code }) =>
        webContents.fromId(guest).executeJavaScript(code),
      { guest, code },
    );
  await expect
    .poll(() => read("!!document.querySelector('.terminal-settings-ui')"))
    .toBe(true);
  await read(
    "window.themeMarker='preserved';window.themeChanges=[];palPlugin.onThemeChanged(t=>themeChanges.push(t.mode));true",
  );
  const setMode = async (mode) => {
    await page.getByRole("button", { name: "账户菜单", exact: true }).click();
    await page.getByRole("menuitem", { name: "外观", exact: true }).hover();
    await page.getByRole("menuitem", { name: "明暗模式", exact: true }).hover();
    await page
      .getByRole("menuitem", {
        name: { dark: "深色", light: "浅色", system: "跟随系统" }[mode],
        exact: true,
      })
      .click();
    await expect
      .poll(() => app.evaluate(({ nativeTheme }) => nativeTheme.themeSource))
      .toBe(mode);
  };
  const colors = [];
  for (const mode of ["dark", "light", "dark"]) {
    await setMode(mode);
    expect(
      await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource),
    ).toBe(mode);
    await expect
      .poll(() => read("palPlugin.snapshot().then(s=>s.theme.mode)"))
      .toBe(mode);
    await expect
      .poll(() =>
        read(
          "getComputedStyle(document.querySelector('.terminal-settings-ui')).colorScheme",
        ),
      )
      .toBe(mode);
    colors.push(
      await read(
        "getComputedStyle(document.querySelector('.terminal-settings-ui')).getPropertyValue('--mu-page').trim()",
      ),
    );
    expect(await read("window.themeMarker")).toBe("preserved");
  }
  expect(colors[0]).not.toBe(colors[1]);
  expect(colors[2]).toBe(colors[0]);
  expect((await read("window.themeChanges")).slice(-2)).toEqual([
    "light",
    "dark",
  ]);
  await setMode("system");
  expect(await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe(
    "system",
  );
  console.log(
    "Theme acceptance passed: native source, live plugin theme and preserved page across switches.",
  );
} catch (error) {
  console.error(
    await app.evaluate(({ BrowserWindow, webContents }) => ({
      windows: BrowserWindow.getAllWindows().map((w) => ({
        url: w.webContents.getURL(),
        views: w.contentView.children.map((v) => ({
          url: v.webContents?.getURL(),
          visible: v.getVisible(),
          bounds: v.getBounds(),
        })),
      })),
      guests: webContents
        .getAllWebContents()
        .map((w) => ({ id: w.id, url: w.getURL() })),
    })),
  );
  for (const p of app.windows())
    console.error(
      await p
        .locator("body")
        .innerText()
        .catch(() => ""),
    );
  throw error;
} finally {
  await app.close();
}
