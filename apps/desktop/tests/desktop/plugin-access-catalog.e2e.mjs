import { _electron as electron, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { localAuthFixture } from "./local-auth-fixture.mjs";
import {
  nativeContributionCall,
  prepareAccount,
  workbenchPage,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const host = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const artifacts = join(
  host,
  "artifacts/desktop/plugin-access-catalog",
  String(Date.now()),
);
const output = process.env.YOMNI_ACCESS_SCREENSHOTS
  ? resolve(process.env.YOMNI_ACCESS_SCREENSHOTS)
  : artifacts;
const profile = join(artifacts, "profile");
process.chdir(host);
await mkdir(output, { recursive: true });
await mkdir(profile, { recursive: true });
await writeFile(join(profile, "gallery.json"), "[]");
const bundled = await prepareBundledPlugins();
const config = parse(await readFile("config/default.yml", "utf8"));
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
  "GH_TOKEN",
  "GITHUB_TOKEN",
])
  delete env[key];
const result = { artifacts, screenshots: [], layoutChecks: [], errors: [] };
let app, page;
const call = (alias, method, input = {}) =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    alias,
    method,
    input,
  );
const button = (name) => page.getByRole("button", { name, exact: true });
const dialog = () => page.locator(".installed-plugin-dialog");
const inspect = () => dialog().locator(".plugin-inspect");
const tech = () => dialog().locator(".plugin-detail-technical");
const catalogue = () => page.locator(".yomni-extension-access-catalog");
const role = (name) => catalogue().locator(`[data-access-role="${name}"]`);
const rows = (name) => role(name).locator(".yomni-extension-access-row");
const heading = () => page.locator(".yomni-extension-identity-copy h1");
const back = () => page.locator(".yomni-extension-back");
const effect = (key) => (item) => (item.effects ?? [item.effect]).includes(key);
const ids = (items) => items.map(({ id }) => id).sort();

async function capture(name) {
  await page.mouse.move(5, 400);
  await page.evaluate(() => document.fonts.ready.then(() => {}));
  await page.waitForTimeout(500);
  const path = join(output, name + ".png");
  await page.screenshot({ path });
  result.screenshots.push(path);
  if (name.startsWith("overview-zh-") || name === "power-zh-light") {
    const bounds = await dialog().boundingBox();
    assert(bounds);
    const preview = join(output, name + "-dialog.png");
    const margin = Math.min(36, bounds.x, bounds.y);
    await page.screenshot({
      path: preview,
      clip: {
        x: bounds.x - margin,
        y: bounds.y - margin,
        width: bounds.width + 2 * margin,
        height: bounds.height + 2 * margin,
      },
    });
    result.screenshots.push(preview);
  }
  const dimensions = await page
    .locator(
      ".plugin-settings-view, .yomni-extension-detail, .yomni-extension-access-catalog, .yomni-extension-access-toolbar, .yomni-extension-access-group, .access-domain, .installed-plugin-dialog, .plugin-summary, .plugin-detail-technical",
    )
    .evaluateAll((nodes) =>
      nodes
        .filter((node) => node.clientWidth)
        .map((node) => {
          const { left, right } = node.getBoundingClientRect();
          return {
            className: node.className,
            left,
            right,
            viewport: innerWidth,
            overflow: node.scrollWidth - node.clientWidth,
          };
        }),
    );
  result.layoutChecks.push({ name, dimensions });
  for (const { className, left, right, viewport, overflow } of dimensions) {
    assert.ok(
      left >= -1 && right <= viewport + 1 && overflow <= 1,
      `${name}: ${className} overflow`,
    );
  }
}

async function openAgents(zh) {
  if (!(await page.locator(".plugin-settings-view").isVisible()))
    await page.locator('[data-workbench-id="plugins"]').click();
  await page
    .getByRole("tab", { name: zh ? "已安装" : "Installed", exact: true })
    .click();
  const bundle = zh ? "智能体与伙伴" : "Agents and companions";
  const plugin = zh ? "智能体" : "Agents";
  await page
    .locator(".market-catalog-grid")
    .getByRole("button", { name: bundle, exact: true })
    .press("Enter");
  await expect(heading()).toHaveText(bundle);
  const member = page
    .locator(".extension-list .yomni-extension-catalog-item")
    .filter({ has: page.getByText(plugin, { exact: true }) });
  await member
    .getByRole("button", { name: plugin, exact: true })
    .press("Enter");
  await expect(
    dialog().getByRole("heading", { name: plugin, exact: true }),
  ).toBeVisible();
  await expect(dialog().locator(".plugin-detail-locations")).toBeVisible();
  await expect(catalogue()).toHaveCount(0);
  await expect(dialog().getByRole("switch")).toHaveAttribute(
    "aria-checked",
    "true",
  );
}

async function leaveAgents(zh) {
  await inspect().click();
  await expect(catalogue()).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog()).toHaveCount(0);
  await expect(button(zh ? "智能体" : "Agents")).toBeFocused();
  await expect(heading()).toHaveText(
    zh ? "智能体与伙伴" : "Agents and companions",
  );
  await back().click();
  await expect(page.locator(".market-catalog-grid").first()).toBeVisible();
}

async function workPowerDetails(installed) {
  const plugin = installed.find(
    (item) => item.manifest.id === "yomni.platform.work-power",
  );
  const title = "Agent 工作电源设置";
  assert(plugin);
  await page.locator('[data-workbench-id="plugins"]').click();
  await page.getByRole("tab", { name: "已安装", exact: true }).click();
  const find = page.getByPlaceholder("搜索已安装的插件或包内成员");
  await find.fill(plugin.manifest.id);
  await button(title).press("Enter");
  await expect(dialog().getByRole("heading", { name: title })).toBeVisible();
  await expect(catalogue()).toHaveCount(0);
  await expect(tech()).toHaveCount(0);
  await expect(dialog().locator(".yomni-dialog-heading")).toContainText(
    "随应用附带",
  );
  await expect(dialog().locator(".plugin-summary")).toContainText("底部状态栏");
  await call("appearance", "setMode", { mode: "light" });
  await capture("power-zh-light");
  await inspect().press("Enter");
  await expect(role("provided").locator(".access-domain")).toHaveCount(1);
  await expect(role("requested").locator(".access-domain")).toHaveCount(3);
  await expect(
    role("provided").locator(".access-domain-relations"),
  ).toContainText("Settings");
  await expect(direction("provided")).toContainText(
    String(plugin.manifest.declarations.provides.access.length),
  );
  await capture("power-access-zh-light");
  const openTech = () =>
    dialog()
      .locator("summary")
      .filter({ hasText: /^技术信息$/ })
      .press("Enter");
  await openTech();
  await expect(tech()).toContainText(plugin.manifest.id);
  await expect(tech()).toContainText("随应用附带");
  await expect(tech()).toContainText("v" + plugin.manifest.version);
  await tech()
    .locator("summary")
    .filter({ hasText: "权限要求" })
    .first()
    .press("Enter");
  for (const permission of plugin.manifest.permissions)
    await expect(
      tech().getByText(permission, { exact: true }).first(),
    ).toBeVisible();
  await capture("power-technical-zh-light");
  await page.keyboard.press("Escape");
  await expect(tech()).toHaveCount(0);
  await expect(inspect()).toBeFocused();
  await resizeNativeWorkbench(app, page, 760, 850);
  await call("appearance", "setMode", { mode: "dark" });
  await capture("power-zh-dark-narrow");
  await inspect().click();
  await openTech();
  await tech()
    .locator("summary")
    .filter({ hasText: "提供：操作目录" })
    .first()
    .click();
  await tech()
    .locator("summary")
    .filter({ hasText: "完整声明" })
    .first()
    .click();
  await expect(tech().locator("pre").first()).toBeVisible();
  await capture("power-technical-zh-dark-narrow");
  await page.keyboard.press("Escape");
  await expect(tech()).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog()).toHaveCount(0);
  await expect(find).toHaveValue(plugin.manifest.id);
  await expect(button(title)).toBeFocused();
  await find.clear();
  await resizeNativeWorkbench(app, page, 1440, 960);
}

async function reviewPackage(access) {
  const pkg = JSON.parse(
    await readFile("../../plugins/agents/package.json", "utf8"),
  );
  const archive = resolve(
    "release/plugin-npm",
    `${pkg.name.replace("@", "").replace("/", "-")}-${pkg.version}.tgz`,
  );
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [path],
    });
  }, archive);
  await button("添加").click();
  await page
    .getByRole("menuitem", { name: /安装插件包|Install plugin package/ })
    .click();
  const review = page.locator(".plugin-install-review");
  await expect(review).toBeVisible({ timeout: 20000 });
  await review.locator(".plugin-install-details > summary").first().click();
  const compact = review.locator(".yomni-extension-access-compact").first();
  await expect(compact).toBeVisible();
  await expect(compact.locator(".yomni-extension-access-toolbar")).toHaveCount(
    0,
  );
  await expect(
    compact.getByText("安装前声明", { exact: true }).first(),
  ).toBeVisible();
  const provided = compact.locator(
    '[data-access-role="provided"] .yomni-extension-access-row',
  );
  await expect(provided).toHaveCount(access.length);
  assert.deepEqual(
    await provided.evaluateAll((nodes) =>
      nodes.map((n) => n.dataset.accessId).sort(),
    ),
    ids(access),
  );
  await provided.first().scrollIntoViewIfNeeded();
  await capture("review-zh-dark");
  await page.keyboard.press("Escape");
  await expect(review).toHaveCount(0);
}
const direction = (name) => role(name).locator(".access-direction-title");
const group = (name, id) => role(name).locator(`[data-access-group="${id}"]`);
const search = () =>
  catalogue().getByRole("textbox", {
    name: /^(搜索能力|Search capabilities)$/,
  });
const filter = (name) =>
  catalogue()
    .locator(".yomni-extension-access-filters")
    .getByRole("button", { name, exact: true });
const capability = (name, id) =>
  rows(name).and(page.locator(`[data-access-id="${id}"]`));
async function expectProvided(expected) {
  await expect(rows("provided")).toHaveCount(expected.length);
  assert.deepEqual(
    await rows("provided").evaluateAll((nodes) =>
      nodes.map((n) => n.dataset.accessId).sort(),
    ),
    ids(expected),
  );
}

async function overview(name, zh, access) {
  if (await catalogue().count()) await inspect().click();
  await expect(catalogue()).toHaveCount(0);
  await expect(dialog().locator(".plugin-summary")).toBeVisible();
  await capture("overview-" + name);
  await inspect().press("Enter");
  await expect(catalogue()).toHaveAttribute("data-view", "detail");
  await expect(direction("provided")).toContainText(String(access.length));
  await expect(direction("requested")).toBeEnabled();
  await expect(role("requested").locator(".access-domain")).toHaveCount(3);
  await expect(role("requested").locator(".access-more")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(role("provided").locator(".access-more")).toHaveCount(0);
  await expect(role("provided").locator(".access-domain")).toHaveCount(
    new Set(access.map((item) => item.group.id)).size,
  );
  const agents = group("provided", "yomni.agents");
  await expect(agents.locator("strong")).toHaveText(
    zh ? "智能体与团队" : "Agents and teams",
  );
  await expect(agents.locator(".access-domain-total")).toHaveText(
    String(access.filter((a) => a.group.id === "yomni.agents").length),
  );
  await expect(
    group("requested", "yomni.runs").locator(".access-domain-relations"),
  ).toContainText("Runs");
  await capture("access-" + name);
  const bounds = await dialog()
    .locator(".plugin-inspection, .yomni-extension-access-catalog")
    .evaluateAll((nodes) =>
      nodes.map((n) => {
        const { left, right } = n.getBoundingClientRect();
        return { left, right };
      }),
    );
  assert.equal(bounds.length, 2);
  assert.ok(
    Math.abs(bounds[0].left - bounds[1].left) <= 1 &&
      Math.abs(bounds[0].right - bounds[1].right) <= 1,
    name + ": access content alignment",
  );
}

async function testOverviewGroups() {
  const more = role("requested").locator(".access-more");
  const domains = role("requested").locator(".access-domain");
  const visible = () =>
    domains.evaluateAll((nodes) =>
      nodes.map((node) => node.dataset.accessGroup),
    );
  const collapsed = await visible();
  const additional = group("requested", "yomni.agents");
  await expect(additional).toHaveCount(0);
  await more.press("Enter");
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await expect(more).toHaveText("收起");
  await expect(additional.locator("strong")).toHaveText("智能体与团队");
  const expanded = await visible();
  assert.deepEqual(expanded.slice(0, 3), collapsed);
  assert.equal(new Set(expanded).size, expanded.length);
  const totals = await domains
    .locator(".access-domain-total")
    .allTextContents();
  await expect(direction("requested")).toContainText(
    String(totals.reduce((sum, total) => sum + Number(total), 0)),
  );
  await capture("overview-expanded-zh-dark");
  await expect(more).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await expect(more).toHaveText(`展开其余 ${expanded.length - 3} 个分类`);
  assert.deepEqual(await visible(), collapsed);
  await search().fill("yomni.");
  await expect(more).toHaveCount(0);
  await expect(domains).toHaveCount(expanded.length);
  assert.deepEqual(await visible(), expanded);
  await search().press("Escape");
  await expect(more).toHaveAttribute("aria-expanded", "false");
  assert.deepEqual(await visible(), collapsed);
  result.requestedGroups = { collapsed, expanded };
}

async function expand(row) {
  const operation = row.locator(".access-operation");
  await operation.locator(":scope > summary").press("Enter");
  await expect(operation).toHaveAttribute("open", "");
  const details = row.locator(".yomni-extension-access-details");
  await details.locator("summary").press("Enter");
  await expect(details).toHaveAttribute("open", "");
  await expect(details.locator("code").first()).toBeVisible();
  return details;
}

async function testProvided(access) {
  await search().fill("yomni.agents.settings.save");
  await expect(
    group("provided", "yomni.agents").locator(".access-domain-total"),
  ).toHaveText("1");
  await search().press("Escape");
  await expect(search()).toHaveValue("");
  await group("provided", "yomni.agents").press("Enter");
  await expectProvided(
    access.filter((item) => item.group.id === "yomni.agents"),
  );
  await expect(group("provided", "yomni.tools")).toHaveCount(0);
  await capture("agents-domain-zh-dark");
  await search().press("Escape");
  await expect(group("provided", "yomni.agents")).toBeFocused();
  await direction("provided").click();
  await expectProvided(access);
  await expect(
    role("provided").locator(".yomni-extension-access-state"),
  ).toHaveCount(0);
  await expect(
    role("provided").getByText("声明待补充", { exact: true }),
  ).toHaveCount(0);
  await filter("读取").click();
  await expectProvided(access.filter(effect("read")));
  await filter("写入").click();
  await expectProvided(access.filter(effect("write")));
  const combined = access.filter(effect("write")).filter(effect("read"));
  assert.ok(combined.length >= 2);
  for (const { id } of combined) {
    const effects = capability("provided", id).locator(
      ".access-operation-effects",
    );
    await expect(effects).toContainText("读取");
    await expect(effects).toContainText("写入");
  }
  await capture("mixed-effects-zh-dark");
  await filter("全部").click();
  await search().fill("scope");
  await expectProvided(combined);
  await search().fill("not-a-capability-7205");
  await expect(catalogue().getByRole("status")).toHaveText(
    "没有符合条件的能力。",
  );
  await search().press("Escape");
  await expect(search()).toHaveValue("");
  await expectProvided(access);
  const id = "yomni.agents.settings.save";
  await search().fill(id);
  await expectProvided([{ id }]);
  const details = await expand(capability("provided", id));
  await expect(details).toContainText("scope");
  await capture("provided-expanded-zh-dark");
  await details.locator("summary").press("Enter");
  await expect(details).not.toHaveAttribute("open", "");
  await catalogue().getByRole("tab", { name: /使用/ }).click();
  await expect(search()).toHaveValue("");
}

async function testRequested(installed) {
  const source = installed.find((item) => item.manifest.id === "yomni.runs");
  const tasks = source.manifest.declarations.provides.access.filter(
    (item) =>
      item.target.contract === "yomni.runs.scheduling" &&
      item.title === "Run scheduled tasks",
  );
  assert.ok(tasks.length > 1);
  const repeated = rows("requested").filter({
    has: page.getByText("运行计划任务", { exact: true }),
  });
  await expect(repeated).toHaveCount(1);
  await expect(repeated.locator(".yomni-extension-access-state")).toBeVisible();
  await expect(repeated.locator(".access-operation-name small")).toContainText(
    String(tasks.length),
  );
  const details = await expand(repeated);
  await expect(details.locator(".access-operation-target")).toHaveCount(
    tasks.length,
  );
  for (const { id } of tasks) await expect(details).toContainText(id);
  result.merged = {
    visibleRows: await rows("requested").count(),
    targets: ids(tasks),
  };
  await repeated.scrollIntoViewIfNeeded();
  await capture("requested-merged-zh-dark");
  await search().fill(tasks.at(-1).id);
  await expect(rows("requested")).toHaveCount(1);
  await expect(rows("requested")).toHaveAttribute(
    "data-access-id",
    "service:runScheduling:" + tasks.at(-1).id,
  );
  await catalogue().getByRole("tab", { name: /提供/ }).click();
  await expect(search()).toHaveValue("");
  await button("返回概览").click();
}

async function testPublic(agents) {
  await button("全部能力").click();
  await expect(rows("catalog").first()).toBeVisible();
  for (const command of agents.manifest.declarations.provides.commands.filter(
    (item) => item.visibility === "private",
  ))
    await expect(capability("catalog", command.id)).toHaveCount(0);
  await search().fill("yomni.agents.settings.save");
  await expect(rows("catalog")).toHaveCount(0);
  const devtools = "yomni.browser.tool.devtools";
  await search().fill(devtools);
  for (const effect of ["读取", "写入"]) {
    await filter(effect).click();
    await expect(capability("catalog", devtools)).toHaveCount(1);
  }
  await capture("public-search-zh-dark");
  await button("返回概览").click();
  await expect(direction("provided")).toBeVisible();
}

async function variant(name, zh, mode, width, access) {
  await resizeNativeWorkbench(app, page, width, width === 760 ? 850 : 960);
  await call("appearance", "setMode", { mode });
  await overview(name, zh, access);
  await direction("provided").click();
  await expectProvided(access);
  await expect(
    group("provided", "yomni.agents").getByRole("heading"),
  ).toHaveText(zh ? "智能体与团队" : "Agents and teams");
  await capture("provided-" + name);
  await catalogue()
    .getByRole("tab", { name: zh ? /使用/ : /Uses/ })
    .click();
  await expect(rows("requested").first()).toBeVisible();
  await capture("requested-" + name);
  await button(zh ? "返回概览" : "Back to overview").click();
}

try {
  await writeFile(env.YOMNI_DEFAULT_CONFIG, stringify(config));
  app = await electron.launch({
    args: [join(host, "tests/desktop/market-gallery-bootstrap.mjs")],
    cwd: host,
    env,
  });
  page = await workbenchPage(app);
  page.setDefaultTimeout(15000);
  page.on("pageerror", (error) => result.errors.push(error.message));
  await prepareAccount(page, auth.credentials);
  await expect(page.locator(".application-layout")).toBeVisible();
  await resizeNativeWorkbench(app, page, 1440, 960);
  await call("appearance", "setMode", { mode: "dark" });
  const installed = (await call("pluginCatalog", "list")).plugins;
  const agents = installed.find(
    ({ manifest }) => manifest.id === "yomni.agents",
  );
  assert(agents, "The real bundled agents plugin is installed");
  const access = agents.manifest.declarations.provides.access;
  const sourceAgents = JSON.parse(
    await readFile("../../plugins/agents/yomni-manifest.json", "utf8"),
  );
  assert.deepEqual(
    access,
    sourceAgents.declarations.provides.access,
    "The installed archive contains the current source declarations",
  );
  result.declarations = access.map(({ id, group, effect, effects }) => ({
    id,
    group: group.id,
    effect,
    effects,
  }));
  await workPowerDetails(installed);
  await openAgents(true);

  await overview("zh-dark", true, access);
  await testOverviewGroups();
  await testProvided(access);
  await testRequested(installed);
  await testPublic(agents);
  await variant("zh-light", true, "light", 1440, access);
  await variant("zh-dark-narrow", true, "dark", 760, access);
  await leaveAgents(true);
  await resizeNativeWorkbench(app, page, 1440, 960);
  await reviewPackage(access);
  await button("账户菜单").click();
  await page.getByRole("menuitem", { name: "外观", exact: true }).hover();
  await page.getByRole("menuitem", { name: "语言", exact: true }).hover();
  await page.getByRole("menuitem", { name: "English", exact: true }).click();
  await expect(button("Account menu")).toBeVisible();
  await openAgents(false);
  await variant("en-dark", false, "dark", 1440, access);
  await variant("en-light-narrow", false, "light", 760, access);
  await leaveAgents(false);

  const unchanged = (items) =>
    items
      .map(({ manifest, enabled, granted }) => [
        manifest.id,
        manifest.version,
        enabled,
        granted,
      ])
      .sort();
  assert.deepEqual(
    unchanged((await call("pluginCatalog", "list")).plugins),
    unchanged(installed),
  );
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
  await app?.close();
  await auth.close();
  await writeFile(
    join(artifacts, "results.json"),
    JSON.stringify(result, null, 2),
  );
  console.log({ artifacts, output, passed: result.passed });
}
