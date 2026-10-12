import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { bundledPluginPath } from "./bundled-plugins.mjs";

const data = await mkdtemp(join(tmpdir(), "modera-icons-"));
const output = resolve("artifacts/desktop/icons");
await mkdir(output, { recursive: true });
const env = {
  ...process.env,
  MODERA_TEST_DATA: data,
  ELECTRON_RENDERER_URL: "",
  MODERA_PLUGINS_DIR: bundledPluginPath(""),
};
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({
  args: [resolve("core/tests/desktop/bootstrap.mjs")],
  env,
});
try {
  const page = await app.firstWindow();
  const home = page.locator('.activity-bar [data-icon="home"]');
  const settings = page.locator('.activity-bar [data-icon="settings"]');
  for (const theme of ["light", "dark"]) {
    await settings.locator("..").click();
    await page.getByRole("button", { name: "主题设置", exact: true }).click();
    await page
      .getByRole("tablist", { name: "显示模式", exact: true })
      .getByRole("tab")
      .nth(theme === "light" ? 1 : 2)
      .click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await page.getByRole("button", { name: "通用设置", exact: true }).click();
    await home.locator("..").click();
    await expect(home).toHaveAttribute("data-icon-weight", "fill");
    await expect(settings).toHaveAttribute("data-icon-weight", "regular");
    const filledHome = await home.innerHTML();
    await settings.locator("..").click();
    await expect(home).toHaveAttribute("data-icon-weight", "regular");
    await expect(settings).toHaveAttribute("data-icon-weight", "fill");
    if (filledHome === (await home.innerHTML()))
      throw new Error("Home glyph did not change between regular and fill");
    const navigation = page.locator(
      '.mu-animated-sidebar-item[aria-current="page"] [data-icon]',
    );
    await expect(navigation).toHaveAttribute("data-icon-weight", "fill");
    await expect(
      page
        .locator(".mu-animated-sidebar-item:not([aria-current]) [data-icon]")
        .first(),
    ).toHaveAttribute("data-icon-weight", "regular");
    await page.screenshot({ path: join(output, `settings-${theme}.png`) });
    await home.locator("..").click();
    await page.screenshot({ path: join(output, `home-${theme}.png`) });
  }
  console.log(`Icon state checks passed. Screenshots: ${output}`);
} finally {
  await app.close();
}
