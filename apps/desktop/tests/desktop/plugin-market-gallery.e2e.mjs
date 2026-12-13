import { _electron as electron, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { localAuthFixture } from "./local-auth-fixture.mjs";
import {
  mockUpdates,
  verifyPluginManagement,
} from "./plugin-management-gallery.mjs";
import {
  nativeContributionCall,
  prepareAccount,
  workbenchPage,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const { values } = parseArgs({
  options: {
    "external-plugins": { type: "string" },
    management: { type: "boolean" },
    screenshots: { type: "string" },
  },
});
const host = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const artifacts = join(
  host,
  "artifacts/desktop",
  `plugin-market-gallery-${Date.now()}`,
);
const screenshots = values.screenshots
  ? resolve(values.screenshots)
  : artifacts;
const external =
  values["external-plugins"] && resolve(values["external-plugins"]);
process.chdir(host);
const profile = join(artifacts, "profile");
const market = join(profile, "data/plugins/market");
await mkdir(market, { recursive: true });
await mkdir(screenshots, { recursive: true });

// Read declarations only. No plugin code, builds, installs or account data are needed.
async function localPlugins(root) {
  const dirs = (await readdir(root, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && entry.name.startsWith("yomni-"))
    .map((entry) => join(root, entry.name));
  return Promise.all(
    dirs.map(async (dir) => ({
      package: JSON.parse(await readFile(join(dir, "package.json"), "utf8")),
      declaration: JSON.parse(
        await readFile(join(dir, "yomni-manifest.json"), "utf8"),
      ),
    })),
  );
}

const valid =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const broken = "data:image/png;base64,YmFk";
function example(_, index) {
  const number = String(index + 1).padStart(3, "0");
  return {
    package: {
      name: `@yomni/plugin-example-${number}`,
      version: "1.0.0",
      description: "Plan the next steps for your workspace.",
      type: "module",
      exports: "./dist/index.cjs",
      yomni: {
        id: `yomni.example-${number}`,
        apiVersion: 1,
        manifest: "./yomni-manifest.json",
        runtime: "node",
      },
    },
    declaration: {
      title: `Workspace planner ${number}`,
      category: index % 2 ? "development" : "productivity",
      author: "Example",
      banner: [valid, broken][index],
      locales: {
        "zh-CN": {
          name: `项目计划 ${number}`,
          description: "安排项目中的后续任务。",
        },
      },
    },
  };
}

const plugins = external
  ? await localPlugins(external)
  : Array.from({ length: 51 }, example);
assert.ok(plugins.length > 4, "The gallery test needs at least five entries");
const updates = values.management && external ? await mockUpdates(plugins) : [];
const releases = plugins.map((plugin) => {
  const id = plugin.package.yomni.id;
  return {
    repository: `gallery/${id}`,
    metadata: {
      format: 1,
      ...plugin,
      asset: {
        name: id + ".tgz",
        bytes: Buffer.byteLength(id),
        sha256: createHash("sha256").update(id).digest("hex"),
        integrity: "sha512-" + createHash("sha512").update(id).digest("base64"),
      },
    },
  };
});
await writeFile(join(profile, "gallery.json"), JSON.stringify(releases));
await writeFile(
  join(market, "source.json"),
  JSON.stringify({
    registry: "https://registry.npmjs.org/",
    packages: [],
    repositories: releases.map(({ repository }) => repository),
    autoUpdate: false,
  }),
);
const bundled = await prepareBundledPlugins();
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
const auth = await localAuthFixture();
config.profiles.default.plugins["yomni.user-accounts"].config = auth.config;
const env = {
  ...process.env,
  YOMNI_DATA_DIR: profile,
  YOMNI_TEST_DATA: profile,
  YOMNI_DEFAULT_CONFIG: join(artifacts, "default.yml"),
  YOMNI_PLUGINS_DIR: bundled,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: bundled,
  ELECTRON_RENDERER_URL: "",
};
for (const key of [
  "ELECTRON_RUN_AS_NODE",
  "YOMNI_CONFIG",
  "YOMNI_DEV_BRIDGE_DIR",
  "GITHUB_TOKEN",
  "GH_TOKEN",
])
  delete env[key];

let app, page;
const result = { artifacts, entries: plugins.length, images: {}, errors: [] };
const firstPage = Math.min(plugins.length, 48);
const cards = () => page.locator(".market-catalog-grid .yomni-catalog-card");
const openAt = (index) =>
  cards().nth(index).locator(".yomni-catalog-card-open");
const covers = () => cards().locator(".yomni-catalog-card-cover");
const button = (name) => page.getByRole("button", { name, exact: true });
const search = () =>
  page.getByRole("textbox", { name: /^(搜索市场|Search market)$/ });
const mode = (mode) =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    "appearance",
    "setMode",
    { mode },
  );
async function capture(name) {
  await page.mouse.move(5, 400);
  await page.waitForTimeout(500);
  const file = join(screenshots, name + ".png");
  await page.screenshot({ path: file });
  const dimensions = await page
    .locator(".plugin-settings-view, .market-catalog-grid, .market-detail")
    .evaluateAll((nodes) =>
      nodes.map((el) => ({
        name: el.className,
        width: el.clientWidth,
        overflow: el.scrollWidth - el.clientWidth,
      })),
    );
  result.images[name] = { file, dimensions };
  for (const { name, overflow } of dimensions)
    assert.ok(overflow <= 1, `${name} overflows by ${overflow}px`);
}

async function gallery(columns) {
  await expect(cards()).toHaveCount(firstPage);
  await expect(covers()).toHaveCount(firstPage);
  await expect
    .poll(() =>
      cards().evaluateAll((nodes) => {
        const cards = nodes.map((node) => node.getBoundingClientRect());
        return cards.filter((card) => Math.abs(card.top - cards[0].top) < 1)
          .length;
      }),
    )
    .toBe(columns);
  const frames = await covers().evaluateAll((nodes) =>
    nodes.map((node) => {
      const { width, height } = node.getBoundingClientRect();
      return { width, height };
    }),
  );
  for (const { width, height } of frames) {
    assert.ok(
      width > 0 && Math.abs(width - height * 1.6) < 2,
      "Expected a 16:10 cover",
    );
    assert.ok(Math.abs(width - frames[0].width) <= 1, "Uneven gallery columns");
  }
}

async function detail(name, keyboard = false) {
  const open = openAt(0);
  const title = await open.getAttribute("aria-label");
  const second = await openAt(1).getAttribute("aria-label");
  if (keyboard) await open.press("Enter");
  else await covers().first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator(".market-detail-content")).toBeVisible();
  await expect(dialog).toContainText(title);
  const access = dialog.locator(".yomni-extension-access-catalog");
  await expect(access).toHaveCount(0);
  await capture(name);
  if (keyboard) {
    const info = dialog.locator(".market-package-info > summary");
    await info.press("Enter");
    await expect(access).toBeVisible();
    const query = access.getByRole("textbox");
    await query.fill("test-capability");
    await query.press("Escape");
    await expect(query).toHaveValue("");
    await info.press("Enter");
    await expect(access).toHaveCount(0);
    await expect(button("上一个插件")).toBeDisabled();
    await page.keyboard.press("ArrowRight");
    await expect(dialog).toContainText(second);
    await button("上一个插件").click();
    await expect(dialog).toContainText(title);
    await button("下一个插件").click();
    await expect(dialog).toContainText(second);
    await page.keyboard.press("ArrowLeft");
    await expect(dialog).toContainText(title);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(cards().first()).toBeVisible();
}

async function keyboardNavigation() {
  await openAt(0).focus();
  await page.keyboard.press("/");
  await expect(search()).toBeFocused();
  const title = await openAt(0).getAttribute("aria-label");
  await search().fill("no-matching-plugin-4481");
  await expect(cards()).toHaveCount(0);
  await search().press("Escape");
  await expect(search()).toHaveValue("");
  await gallery(4);
  await search().fill(title);
  await expect(cards()).toHaveCount(1);
  await capture("market-search");
  await search().press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(title);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(search()).toHaveValue(title);
  await search().press("Escape");
  await gallery(4);
  await openAt(0).focus();
  await page.keyboard.press("ArrowRight");
  await expect(openAt(1)).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(openAt(0)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(openAt(4)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(openAt(0)).toBeFocused();
}

async function locationSearch() {
  const title = await openAt(0).getAttribute("aria-label");
  await openAt(0).click();
  const dialog = page.getByRole("dialog");
  const location = dialog.locator(".market-locations button").first();
  const text = (await location.innerText()).trim();
  await location.click();
  await expect(dialog).toHaveCount(0);
  await expect(search()).toHaveValue(text);
  await expect(cards().filter({ hasText: title })).toHaveCount(1);
  result.location = { title, text, matches: await cards().count() };
  await capture("market-location");
  await search().clear();
  await gallery(4);
}

async function english() {
  await button("账户菜单").click();
  await page.getByRole("menuitem", { name: "外观", exact: true }).hover();
  await page.getByRole("menuitem", { name: "语言", exact: true }).hover();
  await page.getByRole("menuitem", { name: "English", exact: true }).click();
  await expect(button("Account menu")).toBeVisible();
  // Changing the application language may remount the entire workbench.
  if (!(await page.locator(".plugin-settings-view").isVisible()))
    await page.locator('[data-workbench-id="plugins"]').click();
}

async function discovery() {
  await page.getByRole("tab", { name: /^(发现|Discover)$/ }).click();
  await page.getByRole("tab", { name: /^(插件|Plugins)$/ }).click();
  await expect(cards()).toHaveCount(firstPage, { timeout: 30_000 });
  await expect(page.getByRole("alert")).toHaveCount(0);
  await gallery(4);
  await capture("market-light");
  result.artwork = await covers()
    .locator(".market-cover-art")
    .evaluateAll(async (nodes) =>
      Promise.all(
        nodes.map(async (node) => {
          const image = new Image();
          const background = getComputedStyle(node).backgroundImage;
          if (!background.startsWith("url("))
            throw new Error(`Missing artwork for ${node.dataset.artwork}`);
          image.src = JSON.parse(background.slice(4, -1));
          await image.decode().catch(() => {
            throw new Error(
              `Cannot decode ${node.dataset.artwork}: ${background.slice(0, 130)}`,
            );
          });
          return node.dataset.artwork;
        }),
      ),
    );
  await detail("detail-light", true);
  if (external) {
    await locationSearch();
    await cards().last().scrollIntoViewIfNeeded();
    await capture("market-light-bottom");
    await search().scrollIntoViewIfNeeded();
  }
  if (!external) {
    const cover = (number) =>
      cards().filter({ hasText: number }).locator(".yomni-catalog-card-cover");
    await expect
      .poll(() =>
        cover("001")
          .locator("img")
          .evaluate((img) => img.complete && img.naturalWidth),
      )
      .toBe(1);
    await expect(cover("002").locator("img")).toHaveCount(0);
    await expect(cover("002").locator("svg").first()).toBeVisible();
    await button("下一页").click();
    await expect(cards()).toHaveCount(3);
    await capture("market-page-two");
    await button("上一页").click();
    await gallery(4);
  }
  await keyboardNavigation();
  const filters = page
    .getByRole("tablist", { name: "插件分类" })
    .getByRole("tab");
  if ((await filters.count()) > 2) {
    await filters.nth(1).click();
    await expect(cards()).toHaveCount(
      Number(await filters.nth(1).locator("small").textContent()),
    );
    await filters.first().click();
    await gallery(4);
  }
  await button("默认顺序").click();
  await expect(button("名称排序")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".market-section")).toHaveCount(0);
  await button("名称排序").click();
  await gallery(4);
  await button("列表视图").click();
  await expect(button("列表视图")).toHaveAttribute("aria-pressed", "true");
  await expect(covers()).toHaveCount(0);
  await expect(cards()).toHaveCount(firstPage);
  await capture("market-list");
  await button("网格视图").click();
  await gallery(4);
  await button("从其他来源安装").press("Enter");
  await expect(page.getByRole("dialog")).toContainText("GitHub");
  await capture("market-source");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await resizeNativeWorkbench(app, page, 1220, 900);
  await gallery(3);
  await capture("market-light-medium");
  await resizeNativeWorkbench(app, page, 1440, 960);
  await gallery(4);
  await mode("dark");
  await capture("market-dark");
  await detail("detail-dark");
  await resizeNativeWorkbench(app, page, 760, 850);
  await gallery(2);
  await capture("market-dark-narrow");
  await detail("detail-dark-narrow");
  await mode("light");
  await capture("market-light-narrow");
  await resizeNativeWorkbench(app, page, 1440, 960);
  await english();
  await page.getByRole("tab", { name: "Discover", exact: true }).click();
  await page.getByRole("tab", { name: "Plugins", exact: true }).click();
  await expect(button("Grid view")).toBeVisible();
  await gallery(4);
  await capture("market-en-light");
  await mode("dark");
  await capture("market-en-dark");
  await detail("detail-en-dark");
  await button("List view").click();
  await resizeNativeWorkbench(app, page, 760, 850);
  await capture("market-list-en-dark-narrow");
}

try {
  await writeFile(env.YOMNI_DEFAULT_CONFIG, stringify(config));
  app = await electron.launch({
    args: [join(host, "tests/desktop/market-gallery-bootstrap.mjs")],
    cwd: host,
    env,
  });
  page = await workbenchPage(app);
  page.on("pageerror", (error) => result.errors.push(error.message));
  page.setDefaultTimeout(15_000);
  await prepareAccount(page, auth.credentials);
  await expect(page.locator(".application-layout")).toBeVisible();
  await resizeNativeWorkbench(app, page, 1440, 960);
  await mode("light");
  await page.locator('[data-workbench-id="plugins"]').click();
  if (values.management)
    await verifyPluginManagement({
      app,
      page,
      capture,
      mode,
      english,
      updates,
      result,
    });
  else await discovery();
  assert.deepEqual(result.errors, []);
  result.passed = true;
} catch (error) {
  result.error = error.stack;
  if (page && !page.isClosed()) {
    result.ui = await page
      .locator("body")
      .ariaSnapshot()
      .catch(() => "");
    await page
      .screenshot({ path: join(artifacts, "failure.png") })
      .catch(() => {});
  }
  throw error;
} finally {
  if (app) await app.close();
  await auth.close();
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  console.log({
    artifacts,
    screenshots,
    entries: plugins.length,
    passed: result.passed,
  });
}
