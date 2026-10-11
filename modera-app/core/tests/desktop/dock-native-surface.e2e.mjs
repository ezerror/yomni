import { bundledPluginPath } from "./bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

const data = await mkdtemp(join(tmpdir(), "modera-dock-native-"));
let app;
try {
  app = await electron.launch({
    args: [
      resolve("core/tests/desktop/bootstrap.mjs"),
      "--plugins-dir",
      bundledPluginPath(""),
    ],
    env: {
      ...process.env,
      MODERA_TEST_DATA: data,
      MODERA_DATA_DIR: data,
      MODERA_CONFIG: "",
      MODERA_TRUSTED_CORE_PLUGINS_DIR: "",
      ELECTRON_RENDERER_URL: "",
    },
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.modera?.plugins);
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({
      response: 1,
      checkboxChecked: false,
    });
  });
  await page.evaluate(async () => {
    for (const id of [
      "modera.browser",
      "modera.notifications",
      "modera.terminal",
    ]) {
      const ticket = await window.modera.plugins.prepareEnable(id, null, true);
      await window.modera.plugins.setEnabled(
        id,
        null,
        true,
        ticket.value.token,
      );
    }
  });
  await page.getByRole("button", { name: "切换侧栏", exact: true }).click();
  await page
    .locator(".panel-launcher")
    .getByRole("button", { name: /浏览器/ })
    .click();
  const guestIds = () =>
    app.evaluate(({ webContents }) =>
      webContents
        .getAllWebContents()
        .filter(
          (item) =>
            item.getURL().startsWith("df-plugin-ui:") &&
            (item.getURL().endsWith("index.html") ||
              item.getURL().endsWith("terminal.html")),
        )
        .map((item) => item.id),
    );
  await expect.poll(async () => (await guestIds()).length).toBeGreaterThan(0);
  const before = await guestIds();
  const visible = () =>
    app.evaluate(
      ({ BrowserWindow }, ids) =>
        BrowserWindow.getAllWindows()[0].contentView.children.some(
          (view) => ids.includes(view.webContents?.id) && view.getVisible(),
        ),
      before,
    );
  await page
    .locator(".panel-region-right")
    .getByRole("tab", { name: /浏览器/ })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "移至底部面板" }).click();
  await expect(
    page.locator(".panel-region-bottom").getByRole("tab", { name: /浏览器/ }),
  ).toBeVisible();
  await expect.poll(async () => await guestIds()).toEqual(before);
  await expect.poll(visible).toBe(true);
  await page
    .locator(".panel-region-bottom")
    .getByRole("button", { name: "新建面板" })
    .click();
  await page.getByRole("menuitem", { name: /通知/ }).click();
  await page
    .locator(".panel-region-bottom")
    .getByRole("tab", { name: /浏览器/ })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "向右拆分" }).click();
  await expect(page.locator(".panel-region-bottom .panel-pane")).toHaveCount(2);
  await expect.poll(async () => await guestIds()).toEqual(before);
  await expect.poll(visible).toBe(true);
  await page
    .locator(".panel-region-bottom .panel-pane")
    .last()
    .getByRole("button", { name: "新建面板" })
    .click();
  await page.getByRole("menuitem", { name: /^终端/ }).click();
  await expect(
    page.locator(".panel-region-bottom").getByRole("tab", { name: /^终端/ }),
  ).toBeVisible();
  await expect
    .poll(async () => (await guestIds()).length)
    .toBeGreaterThan(before.length);
  const withTerminal = await guestIds();
  await page
    .locator(".panel-region-bottom")
    .getByRole("tab", { name: /^终端/ })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "移至右侧面板" }).click();
  await expect(
    page.locator(".panel-region-right").getByRole("tab", { name: /^终端/ }),
  ).toBeVisible();
  await expect.poll(async () => await guestIds()).toEqual(withTerminal);
  console.log(
    "PASS: native browser and terminal guests survive panel moves and splits",
    data,
  );
} finally {
  await app?.close();
}
