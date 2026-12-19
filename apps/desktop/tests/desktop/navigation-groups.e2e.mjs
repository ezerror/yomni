import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect } from "@playwright/test";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { localAuthFixture } from "./local-auth-fixture.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";
import {
  nativeServiceCall,
  prepareAccount,
  workbenchPage,
} from "./native-services.mjs";

const desktop = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const artifacts = join(
  desktop,
  "artifacts/desktop",
  `navigation-groups-${Date.now()}`,
);
const profile = join(artifacts, "profile");
await mkdir(profile, { recursive: true });
const auth = await localAuthFixture();
const config = parse(
  await readFile(join(desktop, "config/default.yml"), "utf8"),
);
config.profiles.default.plugins["yomni.user-accounts"].config = auth.config;
config.profiles.default.plugins["yomni.memory"].enabled = false;
const configFile = join(artifacts, "fixture.yml");
await writeFile(configFile, stringify(config));
const plugins = await prepareBundledPlugins();
const env = {
  ...process.env,
  YOMNI_TEST_DATA: profile,
  YOMNI_DATA_DIR: profile,
  YOMNI_DEFAULT_CONFIG: configFile,
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
for (const key of [
  "ELECTRON_RUN_AS_NODE",
  "YOMNI_DEV_BRIDGE_DIR",
  "YOMNI_CONFIG",
  "PAL_CONFIG",
  "PAL_DATA_DIR",
])
  delete env[key];
let app, page;
const result = { artifacts, checks: [], pageErrors: [], passed: false };
const zone = (name) => page.locator(`[data-navigation-zone="${name}"]`);
const entry = (id) => page.locator(`.app-sidebar [data-workbench-id="${id}"]`);
const group = () => page.locator("[data-navigation-group]").first();
const key = "yomni.sidebar.navigation-layout";
async function launch() {
  app = await electron.launch({
    args: [join(desktop, "tests/desktop/bootstrap.mjs")],
    cwd: desktop,
    env,
  });
  page = await workbenchPage(app);
  page.setDefaultTimeout(15000);
  page.on("pageerror", (error) => result.pageErrors.push(error.message));
}
async function stop() {
  const pid = await app.evaluate(() => process.pid);
  await app.evaluate(({ webContents }) => {
    for (const contents of webContents.getAllWebContents())
      contents.session.flushStorageData();
  });
  await page.goto("about:blank");
  await new Promise((done) => setTimeout(done, 500));
  await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      process.kill(pid, 0);
    } catch {
      app = undefined;
      return;
    }
    await new Promise((done) => setTimeout(done, 100));
  }
  process.kill(pid);
  app = undefined;
}
async function capture(name) {
  await page.waitForTimeout(400);
  await page.screenshot({
    path: join(artifacts, `${name}.png`),
    animations: "disabled",
  });
}
async function menu(target, name) {
  await target.click({ button: "right" });
  await page.getByRole("menuitem", { name, exact: true }).click();
}
async function drop(source, target, fraction = 0.5) {
  const bounds = await target.boundingBox();
  await source.dragTo(target, {
    targetPosition: {
      x: Math.min(55, bounds.width / 2),
      y: Math.max(1, Math.floor(bounds.height * fraction)),
    },
  });
}
try {
  await launch();
  await prepareAccount(page, auth.credentials);
  await page.evaluate(() => localStorage.setItem("yomni.locale", "zh-CN"));
  await page.reload();
  await resizeNativeWorkbench(app, page, 1280, 900);
  await nativeServiceCall(page, "appearance", "setMode", { mode: "light" });
  await expect(
    zone("top").locator("[data-workbench-id]").first(),
  ).toBeVisible();
  await expect(zone("bottom")).toHaveCSS("display", "none");
  await capture("bottom-empty-light");
  // The default sidebar folds contributed tools behind More tools.
  const disclosure = zone("top").locator(".yomni-navigation-disclosure");
  await expect(disclosure).toHaveAttribute("aria-expanded", "false");
  await disclosure.click();
  await expect(disclosure).toHaveAttribute("aria-expanded", "true");
  await expect(
    zone("top").locator('[data-workbench-id*="scheduler"]').first(),
  ).toBeVisible();
  const initialIds = await zone("top")
    .locator("[data-workbench-id]")
    .evaluateAll((nodes) => nodes.map((node) => node.dataset.workbenchId));
  const movable = initialIds.filter(
    (id) => !["plugins", "connectors"].includes(id),
  );
  assert(movable.length >= 2, "Need two real contributed navigation entries");
  const first = movable.find((id) => id.includes("scheduler")) ?? movable[0];
  const second = movable.find((id) => id.includes("workflow")) ?? movable[1];
  result.entries = { first, second, initialIds };
  await drop(entry(first), entry(second));
  const editor = page.getByRole("textbox", { name: "重命名分组", exact: true });
  await expect(editor).toBeVisible();
  await editor.fill("自动化");
  await editor.press("Enter");
  await expect(group().locator("[data-workbench-id]")).toHaveCount(2);
  const groupId = await group().getAttribute("data-navigation-group");
  const heading = () =>
    group().getByRole("button", { name: "自动化", exact: true });
  await expect(heading()).toHaveAttribute("aria-expanded", "true");
  const newChat = page
    .locator(".app-sidebar .app-sidebar-new")
    .and(page.getByRole("button", { name: "新对话", exact: true }));
  assert.equal(await newChat.getAttribute("draggable"), null);
  assert(
    await newChat.evaluate(
      (node) =>
        !!(
          node.compareDocumentPosition(
            document.querySelector('[data-navigation-zone="top"]'),
          ) & Node.DOCUMENT_POSITION_FOLLOWING
        ),
    ),
  );
  await capture("group-light");
  // Start the native drag before looking up the hidden drop target.
  await heading().hover();
  const source = await heading().boundingBox();
  assert(source);
  const x = source.x + source.width / 2;
  const y = source.y + source.height / 2;
  await page.mouse.down();
  await page.mouse.move(x, y + 12, { steps: 4 });
  await expect(zone("bottom")).toHaveAttribute("data-dragging", "true");
  await expect(zone("bottom")).toBeVisible();
  const target = await zone("bottom").boundingBox();
  assert(target);
  const dropX = target.x + Math.min(55, target.width / 2);
  const dropY = target.y + target.height / 2;
  await page.mouse.move(dropX, dropY, { steps: 8 });
  await page.mouse.move(dropX, dropY + 1);
  await page.mouse.up();
  await expect(zone("bottom").locator("[data-navigation-group]")).toHaveCount(
    1,
  );
  // Chromium rounds the 1 CSS px divider down to a physical pixel at 150% scale.
  const divider = await zone("bottom").evaluate((node) => ({
    width: parseFloat(getComputedStyle(node).borderTopWidth),
    scale: window.devicePixelRatio,
  }));
  assert.equal(
    Math.round(divider.width * divider.scale),
    Math.max(1, Math.floor(divider.scale)),
  );
  await drop(entry("plugins"), zone("bottom"), 0.98);
  await expect(
    zone("bottom").locator('[data-workbench-id="plugins"]'),
  ).toBeVisible();
  await drop(entry(first), entry(second), 0.05);
  await expect(group().locator("[data-workbench-id]").first()).toHaveAttribute(
    "data-workbench-id",
    first,
  );
  await heading().click();
  await expect(heading()).toHaveAttribute("aria-expanded", "false");
  await capture("bottom-collapsed-light");
  await page.reload();
  await expect(heading()).toHaveAttribute("aria-expanded", "false");
  await expect(zone("bottom").locator("[data-navigation-group]")).toHaveCount(
    1,
  );
  await heading().click();
  await entry(first).click();
  await expect(entry(first)).toHaveAttribute("aria-current", "page");
  await newChat.click();
  // A fresh profile has no project to select. Return to the sidebar.
  const picker = page.getByRole("dialog", { name: "选择项目" });
  await expect(picker).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await expect(page.locator(".workspace.new-conversation")).toBeVisible();
  await capture("bottom-expanded-light");
  result.checks.push(
    "native drag creates and names group; new conversation stays first and fixed; group and item move down; children reorder; collapse, reload and real page navigation work",
  );

  await menu(heading(), "重命名分组");
  await editor.fill("取消改名");
  await editor.press("Escape");
  await expect(heading()).toBeVisible();
  await heading().focus();
  await page.keyboard.press("Shift+F10");
  await expect(
    page.getByRole("menuitem", { name: "移到顶部导航", exact: true }),
  ).toBeVisible();
  await capture("keyboard-menu-light");
  await page.keyboard.press("Escape");
  await menu(entry(first), "移出分组");
  await expect(
    zone("bottom").locator(`:scope > [data-navigation-node="${first}"]`),
  ).toHaveCount(1);
  await drop(entry(first), heading());
  await expect(group().locator("[data-workbench-id]")).toHaveCount(2);
  await menu(entry("connectors"), "移到底部导航");
  await menu(entry("connectors"), "移到顶部导航");
  await expect(
    zone("top").locator('[data-workbench-id="connectors"]'),
  ).toBeVisible();
  await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
  await capture("bottom-dark");
  await resizeNativeWorkbench(app, page, 800, 620);
  await capture("narrow-dark");
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  for (const name of ["top", "bottom"])
    assert.equal(
      await zone(name).evaluate(
        (node) => node.scrollWidth > node.clientWidth + 1,
      ),
      false,
    );
  await menu(heading(), "重命名分组");
  await editor.fill("这是一个用于验证窄窗口截断与菜单对齐的较长分组名称");
  await editor.press("Enter");
  await capture("long-name-dark");
  assert.equal(
    await zone("bottom").evaluate(
      (node) => node.scrollWidth > node.clientWidth + 1,
    ),
    false,
  );
  const saved = await page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key)),
    key,
  );
  await stop();
  await launch();
  await expect(
    page.locator(`[data-navigation-group="${groupId}"]`),
  ).toBeVisible();
  assert.deepEqual(
    await page.evaluate((key) => JSON.parse(localStorage.getItem(key)), key),
    saved,
  );
  result.checks.push(
    "rename Enter and Escape; keyboard context menu; move out, rejoin and menu relocation; dark/narrow/long labels; complete process restart persistence",
  );

  await page.evaluate(() => localStorage.setItem("yomni.locale", "en"));
  await page.reload();
  await expect(
    zone("top").getByRole("button", { name: "Connectors", exact: true }),
  ).toBeVisible();
  await group()
    .locator(".yomni-sidebar-navigation-button")
    .first()
    .click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: "Rename group", exact: true }),
  ).toBeVisible();
  await capture("english-menu");
  await page.getByRole("menuitem", { name: "Ungroup", exact: true }).click();
  await expect(page.locator("[data-navigation-group]")).toHaveCount(0);
  for (const id of [first, second])
    await expect(
      zone("bottom").locator(`[data-workbench-id="${id}"]`),
    ).toBeVisible();
  await drop(entry(first), entry("connectors"), 0.05);
  const topOrder = await zone("top")
    .locator("[data-workbench-id]")
    .evaluateAll((nodes) => nodes.map((node) => node.dataset.workbenchId));
  assert.equal(topOrder.indexOf(first) + 1, topOrder.indexOf("connectors"));
  await capture("ungrouped-english");
  await menu(entry(second), "Move to top navigation");
  await expect(zone("bottom")).toBeVisible();
  await menu(entry("plugins"), "Move to top navigation");
  await expect(zone("bottom")).toHaveCSS("display", "none");
  await resizeNativeWorkbench(app, page, 800, 620);
  await capture("bottom-empty-narrow-dark");
  const actualIds = await page
    .locator(".app-sidebar [data-workbench-id]")
    .evaluateAll((nodes) =>
      nodes.map((node) => node.dataset.workbenchId).sort(),
    );
  assert.deepEqual(actualIds, initialIds.sort());
  result.checks.push(
    "English navigation and group menu; ungroup preserves both entries; native upward move and all original navigation entries preserved",
    "empty bottom navigation occupies no space, appears during a native drag, and hides again after the last entry is moved up",
  );
  assert.deepEqual(result.pageErrors, []);
  result.passed = true;
} catch (error) {
  result.error = error.stack;
  process.exitCode = 1;
  await capture("failure").catch(() => {});
} finally {
  if (app) await stop();
  await auth.close();
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  console.log(JSON.stringify(result, null, 2));
}
process.exit(process.exitCode ?? 0);
