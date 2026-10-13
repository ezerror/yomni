import { bundledPluginPath } from "./bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const data = await mkdtemp(join(tmpdir(), "modera-theme-plugin-"));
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
    const ticket = await window.modera.plugins.prepareEnable(
      "modera.starlight-theme",
      null,
      true,
    );
    await window.modera.plugins.setEnabled(
      "modera.starlight-theme",
      null,
      true,
      ticket.value.token,
    );
  });
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "主题设置", exact: true }).click();
  const select = async (name, option) => {
    await page.getByRole("combobox", { name, exact: true }).click();
    await page.getByRole("option", { name: option, exact: true }).click();
  };
  await select("浅色主题", "Starlight Theme");
  await expect
    .poll(() =>
      page
        .locator(".desktop-appearance")
        .evaluate((element) =>
          getComputedStyle(element)
            .getPropertyValue("--mu-page")
            .trim()
            .toLowerCase(),
        ),
    )
    .toBe("#f7f3e9");
  await expect
    .poll(() =>
      page
        .locator(".desktop-appearance")
        .evaluate((element) =>
          getComputedStyle(element)
            .getPropertyValue("--mu-theme-radius")
            .trim(),
        ),
    )
    .toBe("4px");
  await select("深色主题", "Starlight Theme");
  await select("显示模式", "深色");
  await expect
    .poll(() =>
      page
        .locator(".desktop-appearance")
        .evaluate((element) =>
          getComputedStyle(element)
            .getPropertyValue("--mu-page")
            .trim()
            .toLowerCase(),
        ),
    )
    .toBe("#171c25");
  await select("显示模式", "浅色");
  await select("浅色主题", "Modera");
  await select("显示模式", "深色");
  await expect
    .poll(() =>
      page
        .locator(".desktop-appearance")
        .evaluate((element) =>
          getComputedStyle(element)
            .getPropertyValue("--mu-page")
            .trim()
            .toLowerCase(),
        ),
    )
    .toBe("#171c25");
  const selected = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("modera.theme") || "{}"),
  );
  expect(selected.lightThemeId).toBe("modera");
  expect(selected.darkThemeId).toBe("plugin:modera.starlight-theme");
  await page.emulateMedia({ colorScheme: "light" });
  await select("显示模式", "跟随系统");
  await expect
    .poll(() =>
      page
        .locator(".desktop-appearance")
        .evaluate((element) =>
          getComputedStyle(element)
            .getPropertyValue("--mu-theme-radius")
            .trim(),
        ),
    )
    .toBe("");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect
    .poll(() =>
      page
        .locator(".desktop-appearance")
        .evaluate((element) =>
          getComputedStyle(element)
            .getPropertyValue("--mu-page")
            .trim()
            .toLowerCase(),
        ),
    )
    .toBe("#171c25");
  await page.getByRole("button", { name: "星灯主题预览", exact: true }).click();
  let guest;
  await expect
    .poll(async () => {
      guest = app
        .context()
        .pages()
        .find((candidate) => candidate.url().startsWith("df-plugin-ui://"));
      return guest ? guest.getByText("卡片预览", { exact: true }).count() : 0;
    })
    .toBe(1);
  await expect
    .poll(() =>
      guest.evaluate(
        async () => (await window.moderaPlugin.snapshot()).theme?.pluginId,
      ),
    )
    .toBe("modera.starlight-theme");
  await expect
    .poll(() =>
      guest.evaluate(
        async () => (await window.moderaPlugin.snapshot()).theme?.mode,
      ),
    )
    .toBe("dark");
  await page.evaluate(() =>
    window.modera.plugins.setEnabled("modera.starlight-theme", null, false),
  );
  await expect
    .poll(() =>
      page
        .locator(".desktop-appearance")
        .evaluate((element) =>
          getComputedStyle(element)
            .getPropertyValue("--mu-theme-radius")
            .trim(),
        ),
    )
    .toBe("");
  await page.getByRole("button", { name: "主题设置", exact: true }).click();
  await expect(
    page.getByRole("combobox", { name: "深色主题", exact: true }),
  ).toContainText("主题暂不可用");
  await expect(
    page.getByText("所选主题暂不可用，恢复可用后会自动启用。", { exact: true }),
  ).toBeVisible();
  console.log(
    "PASS: unified light/dark theme selection and disabled-plugin fallback",
  );
} finally {
  await app.close();
}
