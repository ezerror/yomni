import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { workbenchPage } from "./native-services.mjs";

const profile = await mkdtemp(join(tmpdir(), "yomni-theme-sweep-"));
const plugins =
  process.env.YOMNI_E2E_PLUGINS ?? (await prepareBundledPlugins());
const app = await electron.launch({
  args: [resolve("tests/desktop/bootstrap.mjs")],
  env: {
    ...process.env,
    YOMNI_DATA_DIR: profile,
    YOMNI_TEST_DATA: profile,
    YOMNI_PLUGINS_DIR: plugins,
    YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  },
});

try {
  const page = await workbenchPage(app);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const menu = page.getByRole("button", { name: /^(账户菜单|Account menu)$/ });
  const skip = page.getByRole("button", { name: /^(跳过登录|Skip sign-in)$/ });
  await expect(menu.or(skip).first()).toBeVisible({ timeout: 30000 });
  if (await skip.isVisible()) await skip.click();
  await expect(menu).toBeVisible({ timeout: 30000 });

  const root = page.locator("html");
  const band = page.locator("[data-sweep-band]");
  const initial = await root.getAttribute("data-theme");
  const other = initial === "dark" ? "light" : "dark";
  const item = (name) => page.getByRole("menuitem", { name });
  const switchMode = async (mode) => {
    await menu.click();
    await item(/^(外观|Appearance)$/).hover();
    await item(/^(明暗模式|Color mode)$/).hover();
    const target = item(mode === "dark" ? /^(深色|Dark)$/ : /^(浅色|Light)$/);
    await expect(target).toBeVisible();
    // Return while the first wave's particles are still on screen.
    if (mode === initial) expect(await band.count()).toBe(1);
    await target.press("Enter");
    await expect(root).toHaveAttribute("data-theme", mode);
    await expect(root).toHaveAttribute("data-sweep", "");
    await expect(band).toHaveCount(1);
  };
  await switchMode(other);
  await expect(root).not.toHaveAttribute("data-sweep", "");
  await switchMode(initial);
  await expect(band).toHaveCount(0, { timeout: 10000 });

  await page.keyboard.press("Control+,");
  const toggle = page.locator(".compact-theme");
  await toggle.click();
  await expect(root).toHaveAttribute("data-theme", other);
  await expect(root).toHaveAttribute("data-sweep", "");
  await toggle.click();
  await expect(root).toHaveAttribute("data-theme", initial);
  await expect(root).toHaveAttribute("data-sweep", "");
  await expect(band).toHaveCount(0, { timeout: 10000 });

  await page.emulateMedia({ reducedMotion: "reduce" });
  await toggle.click();
  await expect(root).toHaveAttribute("data-theme", other);
  await expect(root).not.toHaveAttribute("data-sweep", "");
  await expect(band).toHaveCount(0);
} finally {
  await app.close();
}
