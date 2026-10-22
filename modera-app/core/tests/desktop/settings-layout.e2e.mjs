import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { accountPage, setupAdministrator } from "./account-pages.mjs";
const data = await mkdtemp(join(tmpdir(), "pal-settings-declarations-"));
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
    username: "settingstest",
    password: "Settings-test-123!",
  });
  const ids = ["pal.browser", "pal.imagegen", "pal.usage", "pal.websearch"];
  const settings = await page.evaluate(async (ids) => {
    for (const id of ids) {
      const ticket = await window.modera.plugins.prepareEnable(id, null, true);
      if (!ticket.ok) throw Error(JSON.stringify(ticket));
      const enabled = await window.modera.plugins.setEnabled(
        id,
        null,
        true,
        ticket.value.token,
      );
      if (!enabled.ok) throw Error(JSON.stringify(enabled));
    }
    return window.modera.plugins.settings(null);
  }, ids);
  for (const id of ids) {
    const item = settings.find((s) => s.id === id);
    expect(item).toBeDefined();
    expect(item).not.toHaveProperty("group");
    const surface = await page.evaluate(async (id) => {
      const surface = await window.modera.surfaces.mount({
        kind: "settings",
        id,
        projectId: null,
        locale: "zh-CN",
      });
      await window.modera.surfaces.layout(surface, {
        x: 400,
        y: 140,
        width: 680,
        height: 600,
        visible: true,
        mode: "light",
        accent: "#3978f6",
        colors: { page: "#ffffff", ink: "#111111", card: "#ffffff" },
      });
      return surface;
    }, id);
    await expect
      .poll(() =>
        app.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().some((w) =>
            w.contentView.children.some(
              (v) =>
                v.getVisible() &&
                v.webContents.getURL().startsWith("df-plugin-ui://"),
            ),
          ),
        ),
      )
      .toBe(true);
    const config = await page.evaluate(
      (id) => window.modera.plugins.config(id, null),
      id,
    );
    expect(config).toMatchObject({ ok: true });
    const saved = await page.evaluate(
      ({ id, config }) =>
        window.modera.plugins.saveConfig({
          id,
          projectId: null,
          revision: config.revision,
          overrides: config.overrides,
        }),
      { id, config: config.value },
    );
    expect(saved).toMatchObject({ ok: true });
    await page.evaluate(
      (surface) => window.modera.surfaces.close(surface),
      surface,
    );
  }
  console.log(
    "Settings acceptance passed: four former group consumers discover, mount and save configuration.",
  );
} catch (error) {
  console.error(
    JSON.stringify(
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
      null,
      2,
    ),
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
