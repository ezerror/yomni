import { bundledPluginPath } from "./bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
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
  if (
    await page.evaluate(
      async () =>
        window.modera.userAccounts &&
        (await window.modera.userAccounts.session()).setupRequired,
    )
  ) {
    await page.locator(".account-login").waitFor();
    await page.evaluate(
      (password) =>
        window.modera.userAccounts.setup({
          username: "panel-fixture",
          displayName: "Panel fixture",
          password,
        }),
      randomUUID(),
    );
  }
  await page.locator(".workspace").waitFor();
  await app.evaluate(({ webContents }) => {
    const prototype = Object.getPrototypeOf(webContents.getAllWebContents()[0]);
    const execute = prototype.executeJavaScript;
    prototype.executeJavaScript = function (source, ...rest) {
      if (source.includes("__moderaThemeRevision"))
        source = `(() => { const requestAnimationFrame = () => 0; return (${source}); })()`;
      return execute.call(this, source, ...rest);
    };
  });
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
  await expect.poll(visible).toBe(true);
  await expect
    .poll(() =>
      app.evaluate(async ({ webContents }, ids) => {
        const item = webContents.fromId(ids[0]);
        return item.executeJavaScript("document.body.innerText.trim().length");
      }, before),
    )
    .toBeGreaterThan(0);
  if (process.env.MODERA_PANEL_CAPTURE_DIR) {
    const bytes = await app.evaluate(
      async ({ BrowserWindow, desktopCapturer }) => {
        const window = BrowserWindow.getAllWindows()[0];
        const [width, height] = window.getSize();
        const sources = await desktopCapturer.getSources({
          types: ["window"],
          thumbnailSize: { width, height },
        });
        return sources
          .find((item) => item.id === window.getMediaSourceId())
          .thumbnail.toPNG()
          .toString("base64");
      },
    );
    await mkdir(process.env.MODERA_PANEL_CAPTURE_DIR, { recursive: true });
    await writeFile(
      join(
        process.env.MODERA_PANEL_CAPTURE_DIR,
        "new-conversation-browser.png",
      ),
      Buffer.from(bytes, "base64"),
    );
  }
  console.log(
    "PASS: new-conversation browser shows actual content without animation-frame callbacks",
  );
} finally {
  await app?.close();
}
