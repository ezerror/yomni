import { _electron as electron, expect } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { localAuthFixture } from "./local-auth-fixture.mjs";
import {
  nativeServiceCall,
  prepareAccount,
  workbenchPage,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const desktop = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const output = resolve(
  desktop,
  "artifacts/desktop",
  `brand-logo-${Date.now()}`,
);
const profile = join(output, "profile");
await mkdir(profile, { recursive: true });
const plugins = await prepareBundledPlugins();
const fixture = await localAuthFixture();
let app;
try {
  const config = parse(
    await readFile(join(desktop, "config/default.yml"), "utf8"),
  );
  config.profiles.default.plugins["yomni.user-accounts"].config =
    fixture.config;
  const configFile = join(output, "fixture.yml");
  await writeFile(configFile, stringify(config));
  const env = {
    ...process.env,
    YOMNI_DATA_DIR: profile,
    YOMNI_TEST_DATA: profile,
    YOMNI_DEFAULT_CONFIG: configFile,
    YOMNI_PLUGINS_DIR: plugins,
    YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
    ELECTRON_RENDERER_URL: "",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.YOMNI_DEV_BRIDGE_DIR;
  delete env.YOMNI_CONFIG;
  app = await electron.launch({ args: [desktop], cwd: desktop, env });
  app.process().stderr?.pipe(process.stderr);
  const page = await workbenchPage(app);
  await prepareAccount(page, fixture.credentials);
  const header = page.locator(".app-sidebar .yomni-animated-sidebar-header");
  const brand = header.locator(".workspace-mode-brand");
  const welcome = page
    .locator(".yomni-welcome-brand")
    .getByRole("img", { name: "Yomni", exact: true });
  const icon = brand.locator(".workspace-mode-logo");
  const wordmark = brand.locator(".yomni-brand-wordmark");
  const lettering = wordmark.locator('path[fill="currentColor"]');
  const welcomeWordmark = welcome.locator(".yomni-brand-wordmark");
  const search = header.getByRole("button", {
    name: /^(Search conversations|搜索对话)$/i,
  });
  await expect(brand).toBeVisible({ timeout: 60000 });
  const themeInk = new Map();
  for (const [name, mode, systemMode, width, accent] of [
    ["light", "light", "light", 1180],
    ["dark", "dark", "light", 1180],
    ["custom-accent", "dark", "light", 1180, "#123456"],
    ["system-dark", "system", "dark", 1180],
    ["system-light", "system", "light", 1180],
    ["narrow-light", "light", "light", 790],
    ["narrow-dark", "dark", "dark", 790],
  ]) {
    await page.emulateMedia({
      colorScheme: systemMode,
      reducedMotion: "reduce",
    });
    await nativeServiceCall(page, "appearance", "setMode", { mode });
    await page.evaluate(
      ({ mode, accent }) => {
        localStorage.setItem(
          "yomni.theme",
          JSON.stringify({
            mode,
            lightThemeId: "yomni",
            darkThemeId: "yomni",
            ...(accent ? { lightAccent: accent, darkAccent: accent } : {}),
          }),
        );
      },
      { mode, accent },
    );
    await resizeNativeWorkbench(app, page, width, 760);
    await page.reload();
    await expect(page.locator(".desktop-appearance").first()).toHaveAttribute(
      "data-theme",
      mode,
    );
    await expect(brand).toBeVisible();
    await expect(welcome).toBeVisible();
    await expect(icon).toHaveCSS("width", "24px");
    await expect(icon).toHaveCSS("height", "24px");
    await expect(wordmark).toHaveCSS("width", "56px");
    await expect(welcomeWordmark).toHaveCSS("width", "117px");
    await expect(wordmark.locator("path").first()).toHaveAttribute(
      "d",
      await welcomeWordmark.locator("path").first().getAttribute("d"),
    );
    await expect(lettering).toHaveCSS(
      "fill",
      await welcomeWordmark.evaluate(
        (element) => getComputedStyle(element).color,
      ),
    );
    const ink = await lettering.evaluate(
      (element) => getComputedStyle(element).fill,
    );
    if (name === "light" || name === "dark") themeInk.set(mode, ink);
    else expect(ink).toBe(themeInk.get(mode === "system" ? systemMode : mode));
    await expect(wordmark.locator('path[fill="#4141FD"]')).toHaveCSS(
      "fill",
      "rgb(65, 65, 253)",
    );
    if (accent) {
      await expect
        .poll(() =>
          brand.evaluate((element) =>
            getComputedStyle(element).getPropertyValue("--yomni-accent").trim(),
          ),
        )
        .toBe(accent);
    }
    const bounds = await brand.evaluate((element) => {
      const header = element.closest(".yomni-animated-sidebar-header");
      return {
        brand: element.getBoundingClientRect().toJSON(),
        header: header.getBoundingClientRect().toJSON(),
        search: header.querySelector(".app-sidebar-header-action").getBoundingClientRect().toJSON(),
      };
    });
    const fitsHeader =
      bounds.brand.left >= bounds.header.left - 1 &&
      bounds.brand.right <= bounds.search.left + 1 &&
      bounds.brand.top >= bounds.header.top - 1 &&
      bounds.brand.bottom <= bounds.header.bottom + 1;
    expect(fitsHeader, `${name}: ${JSON.stringify(bounds)}`).toBe(true);
    await expect(search).toBeVisible();
    await page.mouse.move(width - 20, 60);
    await page.screenshot({
      path: join(output, `${name}.png`),
      animations: "disabled",
    });
  }
  expect(themeInk.get("light")).not.toBe(themeInk.get("dark"));
  await search.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await page.screenshot({
    path: join(output, "narrow-search.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  console.log(`Sidebar and welcome brand checks passed: ${output}`);
} finally {
  try {
    await app?.close();
  } finally {
    await fixture.close();
  }
}
