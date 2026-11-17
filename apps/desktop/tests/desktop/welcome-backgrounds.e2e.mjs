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
  nativeContributionCall,
  nativeServiceCall,
  prepareAccount,
  workbenchPage,
} from "./native-services.mjs";

const desktop = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const artifacts = join(
  desktop,
  "artifacts/desktop",
  `welcome-backgrounds-${Date.now()}`,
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
const plugins = process.env.YOMNI_TEST_SOURCE_PLUGINS
  ? resolve(process.env.YOMNI_TEST_SOURCE_PLUGINS)
  : await prepareBundledPlugins();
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
const result = {
  artifacts,
  plugins,
  sourcePlugins: !!process.env.YOMNI_TEST_SOURCE_PLUGINS,
  passed: false,
  checks: [],
  pageErrors: [],
};
let app, page;
const choices = [
  ["clouds-and-swallows", "云间飞鸟"],
  ["apricot-watercolor", "暖杏水彩"],
  ["mint-botanical", "薄荷植物"],
  ["plum-night", "暮紫星空"],
  ["terracotta-geometry", "陶土几何"],
  ["monochrome-ink", "黑白水墨"],
];
const group = () =>
  page.getByRole("group", { name: /背景图片|Background image/ });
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
  await new Promise((resolve) => setTimeout(resolve, 500));
  await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      process.kill(pid, 0);
    } catch {
      app = undefined;
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  process.kill(pid);
  app = undefined;
}
async function settings() {
  await expect(page.locator(".composer textarea")).toBeVisible();
  await page.waitForTimeout(250);
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("yomni.open-settings")),
  );
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: /^(外观|Appearance)$/ })
    .click();
  await expect(group()).toBeVisible();
}
async function home() {
  await page.keyboard.press("Control+n");
  await expect(page.locator(".workspace.new-conversation")).toBeVisible();
}
async function capture(name) {
  if (name.startsWith("settings-")) await group().scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  await page.screenshot({
    path: join(artifacts, `${name}.png`),
    animations: "disabled",
  });
}
async function expectBackground(present) {
  await expect
    .poll(() =>
      page.locator(".workspace.new-conversation").evaluate((node) => {
        const style = getComputedStyle(
          node.closest(".panel-main-column") ?? node,
          "::before",
        );
        return (
          style.backgroundImage.includes("data:image/webp") &&
          style.content !== "none"
        );
      }),
    )
    .toBe(present);
}
async function noOverflow() {
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  assert.equal(
    await group().evaluate((node) => node.scrollWidth > node.clientWidth + 1),
    false,
  );
}
async function checkSidebar(name, drag = true) {
  const toggle = () =>
    page
      .getByRole("button", { name: /^(切换侧栏|Toggle sidebar panel)$/ })
      .first();
  await toggle().click();
  const right = page.locator(".panel-region-right:visible");
  await expect(right).toBeVisible();
  await expect(page.locator(".workspace.new-conversation")).toHaveCSS(
    "background-color",
    "rgba(0, 0, 0, 0)",
  );
  await page.waitForTimeout(650);
  const boundary = () =>
    page.locator(".panel-main-column").evaluate((main) => {
      const style = getComputedStyle(main, "::before");
      const bounds = main.getBoundingClientRect();
      const right = main.parentElement
        .querySelector(".panel-region-right")
        .getBoundingClientRect();
      return {
        gap: right.left - (bounds.right - parseFloat(style.right)),
        corridor: right.left - bounds.right,
        image: style.backgroundImage.includes("data:image/webp"),
      };
    });
  await expect
    .poll(async () => Math.abs((await boundary()).gap))
    .toBeLessThanOrEqual(1);
  assert.equal((await boundary()).image, true);
  assert.equal(Math.round((await boundary()).corridor), 8);
  const handle = page.getByRole("separator", {
    name: /^(调整面板宽度|Resize panel)$/,
  });
  const before = await right.boundingBox();
  const target = await handle.boundingBox();
  if (drag) {
    await page.mouse.move(
      target.x + target.width / 2,
      target.y + target.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      target.x + target.width / 2 - 50,
      target.y + target.height / 2,
      { steps: 8 },
    );
    await page.mouse.up();
    await page.waitForTimeout(650);
    assert.ok((await right.boundingBox()).width > before.width + 10);
  }
  await expect
    .poll(async () => Math.abs((await boundary()).gap))
    .toBeLessThanOrEqual(1);
  await capture(name);
  const backgroundButton = page.getByRole("button", {
    name: /^(切换背景|Change background)$/,
  });
  await page
    .locator(".workspace.new-conversation")
    .hover({ position: { x: 100, y: 100 } });
  await backgroundButton.click();
  const backgroundMenu = page.getByRole("menu", {
    name: /^(切换背景|Change background)$/,
  });
  await expect(backgroundMenu).toBeVisible();
  const popup = await backgroundMenu.boundingBox();
  assert.ok(popup.x >= 0 && popup.y >= 0);
  assert.ok(popup.x + popup.width <= (await page.evaluate(() => innerWidth)));
  await capture(`${name}-background-menu`);
  await page.keyboard.press("Escape");
  await expect(backgroundMenu).toHaveCount(0);
  await toggle().click();
  await expect(right).toHaveCount(0);
  result.checks.push(
    `${name}: artwork reaches sidebar boundary; 8px resize area retained${drag ? " and draggable" : ""}`,
  );
}
try {
  await launch();
  await prepareAccount(page, auth.credentials);
  await page.evaluate(() => localStorage.setItem("yomni.locale", "zh-CN"));
  await page.reload();
  await resizeNativeWorkbench(app, page, 1280, 900);
  await nativeServiceCall(page, "appearance", "setMode", { mode: "light" });
  const backgroundButton = () =>
    page.getByRole("button", { name: /^(切换背景|Change background)$/ });
  const backgroundMenu = () =>
    page.getByRole("menu", { name: /^(切换背景|Change background)$/ });
  await expect(backgroundButton()).toBeVisible();
  const backgroundControl = page.locator(".conversation-background-menu");
  await page.locator(".window-titlebar").hover();
  await expect(backgroundControl).toHaveCSS("opacity", "0");
  await capture("background-button-hidden");
  await page
    .locator(".workspace.new-conversation")
    .hover({ position: { x: 200, y: 150 } });
  await expect(backgroundControl).toHaveCSS("opacity", "1");
  await backgroundButton().hover();
  await expect(backgroundButton()).toHaveCSS(
    "background-color",
    "rgba(0, 0, 0, 0)",
  );
  await expect(backgroundButton()).toHaveCSS("border-top-width", "0px");
  await capture("background-button-transparent");
  await page
    .locator(".workspace.new-conversation")
    .hover({ position: { x: 100, y: 100 } });
  await backgroundButton().click();
  await expect(backgroundMenu()).toBeVisible();
  await page.locator(".window-titlebar").hover();
  await expect(backgroundControl).toHaveCSS("opacity", "1");
  await page.keyboard.press("Escape");
  await expect(backgroundMenu()).toHaveCount(0);
  await expect(backgroundButton()).toBeFocused();
  await page
    .locator(".workspace.new-conversation")
    .click({ position: { x: 200, y: 150 } });
  await page.locator(".window-titlebar").hover();
  await expect(backgroundControl).toHaveCSS("opacity", "0");
  result.checks.push(
    "transparent button reveals on conversation hover, hides on leave, and remains available while its menu is open",
  );
  const corner = await backgroundButton().boundingBox();
  const workspace = await page
    .locator(".workspace.new-conversation")
    .boundingBox();
  assert.ok(
    corner.width <= 28.1 && corner.height <= 28.1,
    JSON.stringify(corner),
  );
  assert.ok(corner.x - workspace.x <= 16);
  assert.ok(workspace.y + workspace.height - corner.y - corner.height <= 16);
  await backgroundButton().focus();
  await page.keyboard.press("Enter");
  await expect(backgroundMenu().getByRole("menuitem")).toHaveCount(7);
  await page.waitForTimeout(400);
  const previews = backgroundMenu().locator(
    "img.conversation-background-preview",
  );
  await expect(previews).toHaveCount(6);
  await expect
    .poll(() =>
      previews.evaluateAll((images) =>
        images.every((image) => image.complete && image.naturalWidth > 0),
      ),
    )
    .toBe(true);
  for (const preview of await previews.all()) {
    const bounds = await preview.boundingBox();
    assert.ok(Math.abs(bounds.width - 64) < 0.1, JSON.stringify(bounds));
    assert.ok(Math.abs(bounds.height - 36) < 0.1, JSON.stringify(bounds));
  }
  await expect(
    backgroundMenu().locator(".conversation-background-preview-none"),
  ).toHaveCount(1);
  await capture("quick-menu-light");
  await backgroundMenu()
    .getByRole("menuitem", { name: "暖杏水彩", exact: true })
    .click();
  await expectBackground(true);
  await settings();
  await expect(
    group().getByRole("button", { name: "暖杏水彩", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await home();
  await page
    .locator(".workspace.new-conversation")
    .hover({ position: { x: 100, y: 100 } });
  await backgroundButton().click();
  await page.keyboard.press("Escape");
  await expect(backgroundMenu()).toHaveCount(0);
  await expect(backgroundButton()).toBeFocused();
  await backgroundButton().focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  await expectBackground(false);
  result.checks.push(
    "bottom-left compact menu supports seven choices, keyboard, Escape and settings synchronization",
  );
  await settings();
  await expect(group().getByRole("button")).toHaveCount(7);
  await expect(
    group().getByRole("button", { name: "无背景", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  for (const [id, name] of choices) {
    const button = group().getByRole("button", { name, exact: true });
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    assert.equal(
      await page.evaluate(
        () =>
          JSON.parse(localStorage.getItem("yomni.theme")).welcomeBackgroundId,
      ),
      id,
    );
    await expect
      .poll(() =>
        button
          .locator("img")
          .evaluate((image) => image.complete && image.naturalWidth > 0),
      )
      .toBe(true);
    await home();
    await expectBackground(true);
    if (
      [
        "clouds-and-swallows",
        "apricot-watercolor",
        "mint-botanical",
        "monochrome-ink",
      ].includes(id)
    )
      await capture(id);
    await settings();
  }
  await noOverflow();
  await capture("settings-light");
  await group().getByRole("button", { name: "云间飞鸟", exact: true }).click();
  await home();
  await checkSidebar("sidebar-light");
  await settings();
  await group().getByRole("button", { name: "无背景", exact: true }).click();
  await home();
  await expectBackground(false);
  await capture("none-light");
  result.checks.push(
    "six distinct backgrounds and none are offered; selections render",
  );
  await settings();
  const plum = group().getByRole("button", { name: "暮紫星空", exact: true });
  await plum.focus();
  await page.keyboard.press("Enter");
  await expect(plum).toHaveAttribute("aria-pressed", "true");
  await home();
  await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
  await expect(page.locator(".desktop-appearance").first()).toHaveAttribute(
    "data-theme",
    "dark",
  );
  await expectBackground(true);
  await capture("clouds-dark");
  await checkSidebar("sidebar-dark");
  await resizeNativeWorkbench(app, page, 800, 720);
  await settings();
  await noOverflow();
  await capture("settings-dark-narrow");
  // Full process restart, retaining only this isolated profile.
  await page.reload();
  await expect(page.locator(".composer textarea")).toBeVisible();
  await expectBackground(true);
  await stop();
  await launch();
  await settings();
  await expect(
    group().getByRole("button", { name: "暮紫星空", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await home();
  await expectBackground(true);
  result.checks.push(
    "keyboard selection and full process restart restore background",
  );
  await settings();
  await group().getByRole("button", { name: "云间飞鸟", exact: true }).click();
  await home();
  await capture("clouds-dark-narrow");
  await checkSidebar("sidebar-dark-narrow", false);
  // A populated conversation must not retain the welcome artwork.
  const call = (method, input) =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      "workflowWrite",
      method,
      input,
    );
  const conversation = await call("create", { args: [] });
  await call("appendUiMessage", {
    args: [
      conversation.id,
      undefined,
      {
        id: crypto.randomUUID(),
        role: "assistant",
        content: "Background visibility fixture",
        createdAt: new Date().toISOString(),
      },
    ],
  });
  await page.evaluate(
    (sessionId) =>
      window.dispatchEvent(
        new CustomEvent("yomni.workbench.open-conversation", {
          detail: { sessionId },
        }),
      ),
    conversation.id,
  );
  await expect(page.locator(".message-row")).toContainText(
    "Background visibility fixture",
  );
  await expect(page.locator(".workspace.new-conversation")).toHaveCount(0);
  await expect(backgroundButton()).toHaveCount(0);
  await capture("populated-conversation");
  result.checks.push("populated conversations exclude welcome background");
  await settings();
  await page
    .getByRole("button", {
      name: /^(恢复默认|Reset defaults|Restore defaults|Reset)$/i,
    })
    .click();
  await expect(
    group().getByRole("button", { name: "无背景", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.evaluate(() => localStorage.setItem("yomni.locale", "en"));
  await page.reload();
  await settings();
  await expect(
    group().getByRole("button", { name: "None", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    group().getByRole("button", { name: "Clouds and swallows", exact: true }),
  ).toBeVisible();
  await capture("settings-english");
  result.checks.push(
    "reset returns to none; English labels available; narrow layouts do not overflow",
  );
  assert.deepEqual(result.pageErrors, []);
  result.passed = true;
} catch (error) {
  result.error = error.stack;
  process.exitCode = 1;
  if (page && !page.isClosed()) await capture("failure").catch(() => {});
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
