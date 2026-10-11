import { bundledPluginPath } from "./bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

const data = await mkdtemp(join(tmpdir(), "modera-plugin-theme-"));
await writeFile(
  join(data, "plugins.json"),
  JSON.stringify({
    installed: [],
    global: { "modera.terminal": true },
    projects: {},
  }),
);
const app = await electron.launch({
  args: [resolve("core/tests/desktop/bootstrap.mjs")],
  env: {
    ...process.env,
    MODERA_TEST_DATA: data,
    MODERA_PLUGINS_DIR: bundledPluginPath(""),
    ELECTRON_RENDERER_URL: "",
  },
});
try {
  const page = await app.firstWindow();
  await page.evaluate(async () => {
    const stored = JSON.parse(localStorage.getItem("modera.theme") || "{}");
    localStorage.setItem(
      "modera.theme",
      JSON.stringify({ ...stored, mode: "dark" }),
    );
    document.documentElement.dataset.theme = "dark";
    await window.modera.app.setTheme("dark");
    window.dispatchEvent(new Event("modera:theme-change"));
  });
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "终端设置", exact: true }).click();
  let guest;
  await expect
    .poll(async () => {
      guest = app
        .context()
        .pages()
        .find((candidate) => candidate.url().startsWith("df-plugin-ui://"));
      return guest ? guest.locator(".terminal-settings-ui").count() : 0;
    })
    .toBe(1);
  await expect
    .poll(() =>
      guest.evaluate(async () =>
        Boolean((await window.moderaPlugin.snapshot()).theme),
      ),
    )
    .toBe(true);
  await expect
    .poll(() =>
      guest.evaluate(
        () =>
          getComputedStyle(document.querySelector(".terminal-settings-ui"))
            .colorScheme,
      ),
    )
    .toBe("dark");
  assert.equal(await guest.locator("#__modera-host-theme").count(), 1);
  await expect
    .poll(() =>
      app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].contentView.children.some(
          (view) =>
            view.webContents?.getURL().startsWith("df-plugin-ui://") &&
            view.getVisible(),
        ),
      ),
    )
    .toBe(true);
  await guest.evaluate(() => {
    window.themeChanges = [];
    window.moderaPlugin.onThemeChanged((theme) =>
      window.themeChanges.push(theme.mode),
    );
  });
  await expect
    .poll(() =>
      guest.evaluate(() => getComputedStyle(document.body).backgroundColor),
    )
    .not.toBe("");
  const setMode = async (mode) =>
    page.evaluate(async (mode) => {
      const stored = JSON.parse(localStorage.getItem("modera.theme") || "{}");
      localStorage.setItem("modera.theme", JSON.stringify({ ...stored, mode }));
      document.documentElement.dataset.theme = mode;
      await window.modera.app.setTheme(mode);
      window.dispatchEvent(new Event("modera:theme-change"));
    }, mode);
  const dark = await guest.evaluate(() =>
    getComputedStyle(document.querySelector(".terminal-settings-ui"))
      .getPropertyValue("--mu-page")
      .trim(),
  );
  await setMode("light");
  await expect
    .poll(() =>
      guest.evaluate(
        () =>
          getComputedStyle(document.querySelector(".terminal-settings-ui"))
            .colorScheme,
      ),
    )
    .toBe("light");
  const light = await guest.evaluate(() =>
    getComputedStyle(document.querySelector(".terminal-settings-ui"))
      .getPropertyValue("--mu-page")
      .trim(),
  );
  await setMode("dark");
  await expect
    .poll(() =>
      guest.evaluate(
        () =>
          getComputedStyle(document.querySelector(".terminal-settings-ui"))
            .colorScheme,
      ),
    )
    .toBe("dark");
  assert.notEqual(dark, light);
  assert.deepEqual(
    (await guest.evaluate(() => window.themeChanges)).slice(-2),
    ["light", "dark"],
  );
  assert.equal(await guest.locator("#__modera-host-theme").count(), 1);
  console.log(
    "PASS: terminal plugin theme follows host immediately without DOM theme observers",
  );
} finally {
  await app.close();
}
