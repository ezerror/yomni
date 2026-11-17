import { _electron as electron, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createTestRenderer } from "./dev-renderer.mjs";

// Uses installed, locked plugin packages and the real host catalogue. The file
// chooser selects the real npm .tgz produced by sync:plugins for review. Complete
// offline .yomni.tgz imports install immediately and do not use this review flow.
const data = await mkdtemp(join(tmpdir(), "yomni-plugin-access-"));
const artifacts = resolve(
  "artifacts/desktop/plugin-access-catalog",
  String(Date.now()),
);
await mkdir(artifacts, { recursive: true });
const renderer = await createTestRenderer(data);
assert(
  renderer,
  "Run with the source renderer to exercise locale/theme changes",
);
const screenshots = [];
const layoutChecks = [];
const pageErrors = [];
let app;
let page;

async function settle() {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolveFrame) =>
      requestAnimationFrame(() => requestAnimationFrame(resolveFrame)),
    );
  });
  await page.waitForTimeout(350);
}

async function screenshot(name, target = page) {
  await settle();
  const path = join(artifacts, `${name}.png`);
  await target.screenshot({ path, animations: "disabled" });
  screenshots.push(path);
}

async function appearance(locale, mode, width = 1500, height = 1100) {
  await page.setViewportSize({ width, height });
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
  await settle();
}

async function assertNoOverflow(name, target) {
  const geometry = await target.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
      left: rect.left,
      right: rect.right,
      viewport: window.innerWidth,
    };
  });
  layoutChecks.push({ name, ...geometry });
  assert(
    geometry.scrollWidth <= geometry.clientWidth + 1,
    `${name}: no horizontal content overflow`,
  );
  assert(geometry.left >= -1 && geometry.right <= geometry.viewport + 1);
}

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
  ) {
    await page.evaluate(
      (password) =>
        window.yomni.userAccounts.setup({
          username: "accessreview",
          displayName: "Access review",
          password,
        }),
      randomUUID(),
    );
  }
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
  page.on("pageerror", (error) => pageErrors.push(error.message));

  const installed = await page.evaluate(() => window.yomni.plugins.list(null));
  const agents = installed.plugins.find(
    (plugin) => plugin.manifest.id === "yomni.agents",
  );
  assert(agents, "The real bundled agents plugin is installed");
  const access = agents.manifest.declarations.provides.access;
  assert.equal(access.length, 5);
  assert.deepEqual(
    [...new Set(access.map((item) => item.group.id))],
    ["yomni.agents"],
  );
  assert.equal(access.filter((item) => item.effect === "read").length, 3);
  assert.equal(access.filter((item) => item.effect === "write").length, 2);
  const sourceAgents = JSON.parse(
    await readFile(resolve("../../plugins/agents/yomni-manifest.json"), "utf8"),
  );
  assert.deepEqual(
    access,
    sourceAgents.declarations.provides.access,
    "The installed archive contains the current source declarations",
  );
  await writeFile(
    join(artifacts, "runtime-catalogue.json"),
    JSON.stringify(
      {
        profile: data,
        plugins: installed.plugins.map((plugin) => ({
          id: plugin.manifest.id,
          state: plugin.state,
          access: plugin.manifest.declarations?.provides?.access ?? [],
        })),
      },
      null,
      2,
    ),
  );

  await appearance("zh-CN", "dark");
  await page.getByRole("button", { name: "插件", exact: true }).first().click();
  await expect(
    page.locator(".yomni-extension-catalog-item").first(),
  ).toBeVisible();
  await screenshot("01-installed-list-zh-dark");
  await page
    .getByRole("textbox", { name: "搜索扩展", exact: true })
    .fill("yomni.agents");
  await expect(page.locator(".yomni-extension-catalog-item")).toHaveCount(1);
  await page.locator(".yomni-extension-catalog-item").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".yomni-extension-detail-header")).toBeVisible();
  const catalogue = page.locator(".yomni-extension-access-catalog");
  const provided = catalogue.locator('[data-access-role="provided"]');
  const group = provided.locator('[data-access-group="yomni.agents"]');
  const rows = group.locator(".yomni-extension-access-row");
  await expect(rows).toHaveCount(5);
  await expect(provided.locator(".yomni-extension-access-group")).toHaveCount(1);
  await expect(
    group.getByRole("heading", { name: "智能体与团队" }),
  ).toBeVisible();
  await expect(provided.locator(".yomni-extension-access-state")).toHaveCount(0);
  await expect(catalogue.getByText("声明待补充", { exact: true })).toHaveCount(
    0,
  );
  await group.scrollIntoViewIfNeeded();
  await screenshot("02-agents-five-group-zh-dark");
  await screenshot("03-agents-five-group-closeup", group);

  const filters = catalogue.locator(".yomni-extension-access-filters");
  await filters.getByRole("button", { name: "读取", exact: true }).click();
  const readable = access.filter((item) =>
    (item.effects ?? [item.effect]).includes("read"),
  );
  await expect(rows).toHaveCount(readable.length);
  await filters.getByRole("button", { name: "写入", exact: true }).click();
  await expect(rows).toHaveCount(2);
  for (const row of await rows.all()) {
    await expect(row.getByText("写入", { exact: true })).toBeVisible();
    await expect(row.getByText("读取", { exact: true })).toBeVisible();
  }
  await catalogue.scrollIntoViewIfNeeded();
  await screenshot("04-write-filter-multiple-effects");
  await filters.getByRole("button", { name: "全部", exact: true }).click();

  const search = catalogue.getByRole("textbox", {
    name: "搜索能力",
    exact: true,
  });
  await search.fill("yomni.agents.settings.save");
  await expect(rows).toHaveCount(1);
  await expect(rows).toHaveAttribute(
    "data-access-id",
    "yomni.agents.settings.save",
  );
  await search.fill("scope");
  await expect(rows).toHaveCount(2);
  await search.fill("no-such-capability-acceptance");
  await expect(catalogue.getByRole("status")).toHaveText(
    "没有符合条件的能力。",
  );
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await expect(rows).toHaveCount(5);
  const details = rows.first().locator(".yomni-extension-access-details");
  await details.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(details).toHaveAttribute("open", "");
  await expect(details.locator("code").first()).toBeVisible();
  await screenshot("05-developer-details-keyboard", group);
  await page.keyboard.press("Enter");
  await expect(details).not.toHaveAttribute("open", "");

  await catalogue
    .getByRole("button", { name: "全部能力", exact: true })
    .click();
  const publicCatalogue = catalogue.locator('[data-access-role="catalog"]');
  await expect(
    publicCatalogue.locator('[data-access-id^="yomni.agents."]'),
  ).toHaveCount(0);
  await search.fill("yomni.browser.tool.devtools");
  const devtools = publicCatalogue.locator(
    '[data-access-id="yomni.browser.tool.devtools"]',
  );
  await expect(devtools).toHaveCount(1);
  for (const effect of ["读取", "写入"]) {
    await filters.getByRole("button", { name: effect, exact: true }).click();
    await expect(devtools).toHaveCount(1);
  }
  await screenshot("06-public-catalogue-multiple-effects");
  await search.fill("");
  await filters.getByRole("button", { name: "全部", exact: true }).click();
  await catalogue.getByRole("button", { name: "本插件", exact: true }).click();
  await expect(rows).toHaveCount(5);

  for (const [name, locale, mode, width, height] of [
    ["07-agents-zh-light", "zh-CN", "light", 1500, 1100],
    ["08-agents-en-dark", "en", "dark", 1500, 1100],
    ["09-agents-en-light", "en", "light", 1500, 1100],
    ["10-agents-zh-dark-narrow", "zh-CN", "dark", 760, 900],
    ["11-agents-en-light-narrow", "en", "light", 760, 900],
  ]) {
    await appearance(locale, mode, width, height);
    await expect(rows).toHaveCount(5);
    await expect(
      group.getByRole("heading", {
        name: locale.startsWith("zh") ? "智能体与团队" : "Agents and teams",
        exact: true,
      }),
    ).toBeVisible();
    await catalogue.scrollIntoViewIfNeeded();
    await assertNoOverflow(`${name}: catalogue`, catalogue);
    await assertNoOverflow(
      `${name}: toolbar`,
      catalogue.locator(".yomni-extension-access-toolbar"),
    );
    await assertNoOverflow(`${name}: group`, group);
    await screenshot(name);
    await screenshot(`${name}-group`, group);
  }

  // Review the actual npm archive produced alongside the locked offline package.
  // The supported npm import path uses the market installation planner; cancel
  // before confirmation. No external provider connection or model run is made.
  await appearance("zh-CN", "dark");
  await page.locator(".yomni-extension-back").click();
  const packageMetadata = JSON.parse(
    await readFile(resolve("../../plugins/agents/package.json"), "utf8"),
  );
  const archive = resolve(
    "release/plugin-npm",
    `${packageMetadata.name.replace("@", "").replace("/", "-")}-${packageMetadata.version}.tgz`,
  );
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [path],
    });
  }, archive);
  await page.locator(".extension-add-menu-trigger").click();
  await page
    .getByRole("menuitem", { name: /安装插件包|Install plugin package/ })
    .click();
  const review = page.locator(".plugin-install-review");
  await expect(review).toBeVisible({ timeout: 30000 });
  await review.locator(".plugin-install-details > summary").first().click();
  const compact = review.locator(".yomni-extension-access-compact").first();
  await expect(compact).toBeVisible();
  await expect(
    compact.locator(
      '[data-access-role="provided"] [data-access-group="yomni.agents"] .yomni-extension-access-row',
    ),
  ).toHaveCount(5);
  await expect(compact.locator(".yomni-extension-access-toolbar")).toHaveCount(0);
  await expect(
    compact.getByText("安装前声明", { exact: true }).first(),
  ).toBeVisible();
  await compact.scrollIntoViewIfNeeded();
  await screenshot("12-installation-review-zh-dark");
  const reviewGroup = compact.locator(
    '[data-access-role="provided"] [data-access-group="yomni.agents"]',
  );
  await reviewGroup.scrollIntoViewIfNeeded();
  await screenshot("13-installation-provided-group", reviewGroup);
  await page.keyboard.press("Escape");
  await expect(review).toHaveCount(0);
  const afterReview = await page.evaluate(() => window.yomni.plugins.list(null));
  assert.deepEqual(
    afterReview.plugins.map((plugin) => [plugin.manifest.id, plugin.state]),
    installed.plugins.map((plugin) => [plugin.manifest.id, plugin.state]),
    "Cancelling the review leaves installed plugins and activation unchanged",
  );
  assert.deepEqual(
    pageErrors,
    [],
    "No renderer errors during the catalogue review",
  );
  await writeFile(
    join(artifacts, "results.json"),
    JSON.stringify(
      { profile: data, screenshots, layoutChecks, pageErrors },
      null,
      2,
    ),
  );
  console.log(
    `PASS: real installed catalogue, five grouped agents operations, mixed effects, search, keyboard disclosure, public visibility, both locales/themes, narrow layouts and cancelled installation review.\nArtifacts: ${artifacts}`,
  );
} catch (error) {
  await page
    ?.screenshot({ path: join(artifacts, "failure.png") })
    .catch(() => {});
  console.error(`Isolated profile: ${data}\nArtifacts: ${artifacts}`);
  throw error;
} finally {
  await app?.close();
  await renderer?.close();
}
