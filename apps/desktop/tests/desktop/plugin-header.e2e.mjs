import { _electron as electron, expect } from "@playwright/test";
import { createTestRenderer } from "./dev-renderer.mjs";
import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
const data = await mkdtemp(join(tmpdir(), "yomni-plugin-header-"));
const artifacts = resolve("artifacts/plugin-header");
await mkdir(artifacts, { recursive: true });
const renderer = await createTestRenderer(data);
let app, page;
try {
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      YOMNI_TEST_DATA: data,
      ELECTRON_RENDERER_URL: renderer.resolvedUrls.local[0],
    },
  });
  page = await app.firstWindow();
  await page.waitForFunction(() => !!window.yomni);
  if (
    await page.evaluate(
      async () => (await window.yomni.userAccounts.session()).setupRequired,
    )
  )
    await page.evaluate(
      (password) =>
        window.yomni.userAccounts.setup({
          username: "review",
          displayName: "Review",
          password,
        }),
      randomUUID(),
    );
  await expect
    .poll(
      async () => {
        for (const p of app.windows())
          if (
            await p
              .locator(".activity-bar")
              .isVisible()
              .catch(() => false)
          ) {
            page = p;
            return true;
          }
        return false;
      },
      { timeout: 30000 },
    )
    .toBe(true);
  await page.getByRole("button", { name: "插件", exact: true }).first().click();
  await expect(page.locator(".yomni-extension-catalog-item").first()).toBeVisible({
    timeout: 30000,
  });
  const nav = page.locator(".plugin-workbench-navigation");
  assert.match(
    await nav.locator(".yomni-tabs").getAttribute("class"),
    /yomni-tabs-underline/,
  );
  await expect(
    page.locator(".extension-manager > .yomni-settings-heading"),
  ).toBeHidden();
  const heading = await nav.locator("h1").boundingBox(),
    card = await page
      .locator(".yomni-extension-catalog-item")
      .first()
      .boundingBox();
  assert(
    Math.abs(heading.x - card.x) <= 2,
    "Header and catalog share their left inset",
  );
  await expect(
    nav.getByRole("button", { name: "添加", exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: join(artifacts, "list.png") });
  await nav.getByRole("button", { name: "添加", exact: true }).click();
  await expect(page.getByRole("menu").last()).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(artifacts, "add-menu.png") });
  await page.keyboard.press("Escape");
  await page.locator(".yomni-extension-catalog-item").first().focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".yomni-extension-detail-header")).toBeVisible();
  await expect(
    nav.getByRole("button", { name: "添加", exact: true }),
  ).toHaveCount(0);
  await page.screenshot({ path: join(artifacts, "detail.png") });
  await page.locator(".yomni-extension-back").click();
  await expect(
    nav.getByRole("button", { name: "添加", exact: true }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "发现", exact: true }).click();
  await expect(page.locator(".plugin-market")).toBeVisible();
  await expect(
    nav.getByRole("button", { name: "添加", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("tab", { name: "已安装", exact: true }).click();
  await expect(
    nav.getByRole("button", { name: "添加", exact: true }),
  ).toBeVisible();
  await page.setViewportSize({ width: 760, height: 820 });
  await page.screenshot({ path: join(artifacts, "narrow.png") });
  assert.equal(await nav.evaluate((e) => e.scrollWidth > e.clientWidth), false);
  await page.evaluate(async () => {
    const theme = await import("/src/app/theme.ts");
    theme.saveThemePreferences({
      ...theme.readThemePreferences(),
      mode: "dark",
    });
  });
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(artifacts, "dark.png") });
  console.log(
    "PASS: aligned header, single title, underline tabs, header action menu, detail/back, navigation and narrow viewport.",
  );
} catch (error) {
  await page
    ?.screenshot({ path: join(artifacts, "failure.png") })
    .catch(() => {});
  throw error;
} finally {
  await app?.close();
  await renderer?.close();
}
