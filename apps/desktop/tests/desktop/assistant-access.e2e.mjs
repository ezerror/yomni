import { _electron as electron, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createTestRenderer } from "./dev-renderer.mjs";

const artifacts = resolve(
  "artifacts/desktop",
  `assistant-access-${Date.now()}`,
);
await mkdir(artifacts, { recursive: true });
const data = await mkdtemp(join(artifacts, "profile-"));
const renderer = await createTestRenderer(data);
assert(renderer, "Run with the source renderer for locale and theme changes");
const screenshots = [];
const errors = [];
let app;
let page;
try {
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      YOMNI_TEST_DATA: data,
      YOMNI_DATA_DIR: data,
      ELECTRON_RENDERER_URL: renderer.resolvedUrls.local[0],
    },
  });
  const account = await app.firstWindow();
  await account.waitForFunction(() => !!window.yomni?.userAccounts);
  await account.evaluate(() =>
    window.yomni.userAccounts.setup({
      username: "assistant-access-test",
      displayName: "Acceptance",
      password: "isolated-test-password-123",
    }),
  );
  await expect
    .poll(
      async () => {
        for (const candidate of app.windows()) {
          if (
            await candidate
              .locator(".activity-bar")
              .isVisible()
              .catch(() => false)
          ) {
            page = candidate;
            return true;
          }
        }
        return false;
      },
      { timeout: 60000 },
    )
    .toBe(true);
  page.setDefaultTimeout(15000);
  page.on("pageerror", (error) => errors.push(error.message));
  const source = JSON.parse(
    await readFile(
      resolve("../../plugins/assistants/yomni-manifest.json"),
      "utf8",
    ),
  );
  const installed = await page.evaluate(() => window.yomni.plugins.list(null));
  const assistant = installed.plugins.find(
    (plugin) => plugin.manifest.id === "yomni.app-assistants",
  );
  assert(assistant, "The ordinary bundled assistant package is installed");
  assert.deepEqual(
    assistant.manifest.declarations.provides.access,
    source.declarations.provides.access,
  );
  assert.deepEqual(assistant.manifest.permissions, source.permissions);

  const appearance = async (locale, mode, width) => {
    const window = await app.browserWindow(page);
    await window.evaluate((window, width) => window.setSize(width, 900), width);
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(
      async ({ locale, mode }) => {
        const { i18n } = await import("/src/i18n/index.ts");
        const theme = await import("/src/app/theme.ts");
        await i18n.changeLanguage(locale);
        theme.saveThemePreferences({ ...theme.readThemePreferences(), mode });
      },
      { locale, mode },
    );
    await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(350);
  };
  const screenshot = async (name, target = page) => {
    await page.waitForTimeout(350);
    const path = join(artifacts, `${name}.png`);
    await target.screenshot({ path, animations: "disabled" });
    screenshots.push(path);
  };
  await appearance("zh-CN", "dark", 1280);
  await page.getByRole("button", { name: "插件", exact: true }).first().click();
  const filter = page.getByRole("textbox", { name: "搜索扩展", exact: true });
  await filter.fill("yomni.app-assistants");
  const card = page.locator(".yomni-extension-catalog-item");
  await expect(card).toHaveCount(1);
  await screenshot("01-list-zh-dark");
  await card.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".yomni-extension-detail-header")).toBeVisible();
  const catalog = page.locator(".yomni-extension-access-catalog");
  const group = catalog.locator(
    '[data-access-role="provided"] [data-access-group="yomni.app-assistants"]',
  );
  const rows = group.locator(".yomni-extension-access-row");
  const definitions = source.declarations.provides.access;
  for (const [locale, mode, width] of [
    ["zh-CN", "dark", 1280],
    ["zh-CN", "light", 1280],
    ["en", "dark", 1280],
    ["en", "light", 1280],
    ["zh-CN", "dark", 760],
    ["en", "light", 760],
  ]) {
    await appearance(locale, mode, width);
    // Switching language remounts the plugin page; reopen the same details.
    if (!(await page.locator(".yomni-extension-detail-header").isVisible())) {
      await page
        .getByRole("textbox", { name: /搜索扩展|Search.*extensions/ })
        .fill("yomni.app-assistants");
      await expect(card).toHaveCount(1);
      await card.focus();
      await page.keyboard.press("Enter");
      await expect(page.locator(".yomni-extension-detail-header")).toBeVisible();
    }
    await expect(rows).toHaveCount(definitions.length);
    for (const entry of definitions) {
      const copy = locale === "zh-CN" ? entry.locales[locale] : entry;
      const row = group.locator(`[data-access-id="${entry.id}"]`);
      await expect(
        row.locator(".yomni-extension-access-row-heading > strong"),
      ).toHaveText(copy.title);
      await expect(row.locator(".yomni-extension-access-description")).toHaveText(
        copy.description,
      );
    }
    await expect(
      catalog.getByText(/声明待补充|Declaration incomplete/, { exact: true }),
    ).toHaveCount(0);
    await rows.first().scrollIntoViewIfNeeded();
    const geometry = await catalog.evaluate((element) => ({
      client: element.clientWidth,
      scroll: element.scrollWidth,
    }));
    assert(
      geometry.scroll <= geometry.client + 1,
      "The catalog does not overflow horizontally",
    );
    await screenshot(`detail-${locale}-${mode}-${width}`);
    const search = catalog.getByRole("textbox", {
      name: locale === "zh-CN" ? "搜索能力" : "Search capabilities",
      exact: true,
    });
    await search.fill(
      locale === "zh-CN" ? "插件内部命令" : "Plugin internal command",
    );
    await expect(rows).toHaveCount(4);
    await group.scrollIntoViewIfNeeded();
    await screenshot(`capabilities-${locale}-${mode}-${width}`, group);
    await search.press("Escape");
    await expect(rows).toHaveCount(definitions.length);
  }
  const search = catalog.getByRole("textbox", {
    name: "Search capabilities",
    exact: true,
  });
  await search.fill("yomni.app-assistants.ui");
  await expect(rows).toHaveCount(1);
  for (const name of ["Read", "Write"]) {
    await catalog
      .locator(".yomni-extension-access-filters")
      .getByRole("button", { name, exact: true })
      .click();
    await expect(rows).toHaveCount(1);
  }
  const details = rows.locator(".yomni-extension-access-details");
  await details.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(details).toHaveAttribute("open", "");
  await screenshot("internal-command-details", rows);
  await page.keyboard.press("Enter");
  await expect(details).not.toHaveAttribute("open", "");
  await search.press("Escape");
  await expect(search).toHaveValue("");
  assert.deepEqual(errors, []);
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(
      {
        screenshots,
        errors,
        capabilities: definitions.length,
        sourceMatchesArchive: true,
      },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify({
      artifacts,
      screenshots: screenshots.length,
      capabilities: definitions.length,
      errors,
    }),
  );
} catch (error) {
  if (page && !page.isClosed())
    await page
      .screenshot({ path: join(artifacts, "failure.png") })
      .catch(() => {});
  throw error;
} finally {
  await app?.close();
  await renderer.close();
}
