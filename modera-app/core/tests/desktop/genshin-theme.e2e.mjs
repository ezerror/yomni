import { bundledPluginPath } from "./bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const data = await mkdtemp(join(tmpdir(), "modera-genshin-theme-"));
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
  page.setDefaultTimeout(12000);
  await page.evaluate(async () => {
    const project = await window.modera.projects.list();
    const ticket = await window.modera.plugins.prepareEnable(
      "modera.genshin-theme",
      project.activeId,
      true,
    );
    await window.modera.plugins.setEnabled(
      "modera.genshin-theme",
      project.activeId,
      true,
      ticket.value.token,
    );
  });
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "主题设置", exact: true }).click();
  await page.getByRole("combobox", { name: "主题插件", exact: true }).click();
  await page
    .getByRole("option", { name: "Fantasy Adventure Theme", exact: true })
    .click();
  await expect
    .poll(() =>
      page
        .locator(".desktop-appearance")
        .evaluate((element) =>
          getComputedStyle(element)
            .getPropertyValue("--mu-theme-sidebar")
            .trim()
            .toLowerCase(),
        ),
    )
    .toBe("#ede4d0");
  await expect
    .poll(() =>
      page
        .locator(".desktop-settings-ui")
        .evaluate((element) =>
          getComputedStyle(element)
            .getPropertyValue("--mu-page")
            .trim()
            .toLowerCase(),
        ),
    )
    .toBe("#f6f0e2");
  await expect
    .poll(() =>
      page
        .locator(".desktop-settings-ui")
        .evaluate((element) =>
          getComputedStyle(element)
            .getPropertyValue("--mu-accent")
            .trim()
            .toLowerCase(),
        ),
    )
    .toBe("#84602c");
  await expect
    .poll(() =>
      page
        .locator(".desktop-settings-ui")
        .evaluate((element) =>
          getComputedStyle(element)
            .getPropertyValue("--mu-muted")
            .trim()
            .toLowerCase(),
        ),
    )
    .toBe("#687678");
  await expect
    .poll(() =>
      page
        .locator(".desktop-appearance")
        .evaluate((element) =>
          getComputedStyle(element)
            .getPropertyValue("--mu-theme-chat-image")
            .includes("blob:"),
        ),
    )
    .toBe(true);
  if (process.env.MODERA_THEME_SCREENSHOT) {
    await page.locator(".mu-settings-workspace-topbar button").click();
    await page.screenshot({ path: process.env.MODERA_THEME_SCREENSHOT });
    await page.getByRole("button", { name: "设置", exact: true }).click();
  }
  await page.getByRole("button", { name: "幻想冒险主题", exact: true }).click();
  let guest;
  await expect
    .poll(async () => {
      guest = app
        .context()
        .pages()
        .find((candidate) => candidate.url().startsWith("df-plugin-ui://"));
      return guest ? guest.getByText("任务卡片", { exact: true }).count() : 0;
    })
    .toBe(1);
  await expect
    .poll(() =>
      guest.evaluate(
        async () => (await window.moderaPlugin.snapshot()).theme?.pluginId,
      ),
    )
    .toBe("modera.genshin-theme");
  await expect
    .poll(() =>
      guest
        .locator(".mu-settings-panel")
        .first()
        .evaluate((element) => getComputedStyle(element).backgroundColor),
    )
    .toBe("rgb(255, 251, 241)");
  await page.evaluate(() => {
    const stored = JSON.parse(localStorage.getItem("modera.theme") || "{}");
    localStorage.setItem(
      "modera.theme",
      JSON.stringify({ ...stored, mode: "dark" }),
    );
    document.documentElement.dataset.theme = "dark";
    window.dispatchEvent(new Event("modera:theme-change"));
  });
  await expect
    .poll(() =>
      guest.evaluate(
        async () => (await window.moderaPlugin.snapshot()).theme?.mode,
      ),
    )
    .toBe("dark");
  await expect
    .poll(() =>
      page
        .locator(".desktop-appearance")
        .evaluate((element) =>
          getComputedStyle(element)
            .getPropertyValue("--mu-theme-sidebar")
            .trim()
            .toLowerCase(),
        ),
    )
    .toBe("#192833");
  if (process.env.MODERA_THEME_SCREENSHOT) {
    await page.locator(".mu-settings-workspace-topbar button").click();
    await page.screenshot({
      path: process.env.MODERA_THEME_SCREENSHOT.replace(/\.png$/, "-dark.png"),
    });
  }
  await page.evaluate(async () => {
    const project = await window.modera.projects.list();
    await window.modera.plugins.setEnabled(
      "modera.genshin-theme",
      project.activeId,
      false,
    );
  });
  await expect
    .poll(() =>
      page
        .locator(".desktop-appearance")
        .evaluate((element) =>
          getComputedStyle(element)
            .getPropertyValue("--mu-theme-chat-image")
            .trim(),
        ),
    )
    .toBe("");
  console.log(
    "PASS: fantasy theme asset, host regions, guest components, dark mode and fallback",
  );
} finally {
  await app.close();
}
