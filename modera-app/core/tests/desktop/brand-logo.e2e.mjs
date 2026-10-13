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
  const page = await app.firstWindow();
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
    const logo = page.locator(".app-mark").first();
    await expect(logo).toBeVisible();
    const dark =
      mode === "dark" || (mode === "system" && systemMode === "dark");
    await expect
      .poll(() =>
        logo
          .locator('[data-logo-eye="left"]')
          .evaluate((el) => getComputedStyle(el).fill),
      )
      .toBe(dark ? "rgb(255, 255, 255)" : "rgb(0, 0, 0)");
    const rgb = accent === "#ef6624" ? "rgb(239, 102, 36)" : "rgb(18, 52, 86)";
    await expect
      .poll(() =>
        logo
          .locator('[data-logo-eye="right"]')
          .evaluate((el) => getComputedStyle(el).fill),
      )
      .toBe(rgb);
    await expect
      .poll(() =>
        logo.evaluate((el) =>
          getComputedStyle(el).getPropertyValue("--mu-accent").trim(),
        ),
      )
      .toBe(accent);
    await page.screenshot({ path: join(output, `${name}.png`) });
  }
  console.log(
    `Logo light/dark, custom accent and system mode checks passed: ${output}`,
  );
} finally {
  await app.close();
}
