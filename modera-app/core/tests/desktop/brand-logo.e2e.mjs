import { accountPage, setupAdministrator } from "./account-pages.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const data = await mkdtemp(join(tmpdir(), "modera-brand-logo-"));
const output = resolve("artifacts/desktop/brand-logo");
await mkdir(output, { recursive: true });
const env = {
  ...process.env,
  MODERA_TEST_DATA: data,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({
  args: [resolve("core/tests/desktop/bootstrap.mjs")],
  env,
});
try {
  const page = await setupAdministrator(app, await accountPage(app), {
    username: "brand-test",
    password: "Brand-logo-test-2026",
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const [name, mode, systemMode, accent] of [
    ["light", "light", "light", "#ef6624"],
    ["dark", "dark", "light", "#ef6624"],
    ["custom-accent", "dark", "light", "#123456"],
    ["system-dark", "system", "dark", "#ef6624"],
    ["system-light", "system", "light", "#ef6624"],
  ]) {
    await page.emulateMedia({ colorScheme: systemMode });
    await page.evaluate(
      ({ mode, accent }) => {
        localStorage.setItem(
          "modera.theme",
          JSON.stringify({
            mode,
            lightThemeId: "modera",
            darkThemeId: "modera",
            ...(accent !== "#ef6624"
              ? { lightAccent: accent, darkAccent: accent }
              : {}),
          }),
        );
      },
      { mode, accent },
    );
    await page.reload();
    const logo = page.locator(".app-sidebar-logo");
    await expect(logo).toBeVisible();
    await expect(
      page.getByRole("img", { name: "AnyPal", exact: true }),
    ).toBeVisible();
    await expect(logo).toHaveCSS("width", "132px");
    await expect(logo).toHaveAttribute("viewBox", "0 0 1320 365");
    const fitsHeader = await logo.evaluate((el) => {
      const logoBounds = el.getBoundingClientRect();
      const headerBounds = el
        .closest(".mu-animated-sidebar-header")
        .getBoundingClientRect();
      return (
        logoBounds.top >= headerBounds.top &&
        logoBounds.bottom <= headerBounds.bottom
      );
    });
    expect(fitsHeader).toBe(true);
    await expect
      .poll(() =>
        logo
          .locator('[data-logo-symbol="anypal"]')
          .evaluate((el) => getComputedStyle(el).fill),
      )
      .toBe("rgb(255, 84, 46)");
    await expect
      .poll(() =>
        logo.evaluate((el) =>
          getComputedStyle(el).getPropertyValue("--mu-accent").trim(),
        ),
      )
      .toBe(accent);
    const dark =
      mode === "dark" || (mode === "system" && systemMode === "dark");
    const appIcon = page.locator(".app-mark").first();
    await expect(appIcon).toBeVisible();
    await expect(appIcon.locator('[data-logo-background="anypal"]')).toHaveCSS(
      "fill",
      dark ? "rgb(255, 84, 46)" : "rgb(255, 249, 240)",
    );
    await expect(appIcon.locator('[data-logo-symbol="anypal"]')).toHaveCSS(
      "fill",
      dark ? "rgb(255, 249, 240)" : "rgb(255, 84, 46)",
    );
    await page.screenshot({ path: join(output, `${name}.png`) });
  }
  console.log(
    `Logo light/dark, custom accent and system mode checks passed: ${output}`,
  );
} finally {
  await app.close();
}
