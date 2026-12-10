import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect } from "@playwright/test";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import {
  nativeContributionCall,
  nativeServiceCall,
  workbenchPage,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const host = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const artifacts = join(
  host,
  "artifacts/desktop",
  `sidebar-titles-${Date.now()}`,
);
const profile = join(artifacts, "profile");
await mkdir(profile, { recursive: true });
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
const configPath = join(artifacts, "config.yml");
await writeFile(configPath, stringify(config));

const plugins =
  process.env.YOMNI_E2E_PLUGINS ?? (await prepareBundledPlugins());
const env = {
  ...process.env,
  YOMNI_TEST_DATA: profile,
  YOMNI_DATA_DIR: profile,
  YOMNI_DEFAULT_CONFIG: configPath,
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;

const app = await electron.launch({
  args: [join(host, "tests/desktop/bootstrap.mjs")],
  cwd: host,
  env,
});

try {
  const page = await workbenchPage(app);
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const call = (alias, method, input) =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      alias,
      method,
      input,
    );
  const importProject = async (name, directory) => {
    const path = join(artifacts, directory);
    await mkdir(path);
    await call("projectOperations", "importDirectory", {
      path,
      displayName: name,
    });
    const { items } = await call("projects", "list", {});
    return items.find((item) => item.name === name).id;
  };
  const createChat = async (id, title) => {
    const chat = await call("workflowWrite", "create", { args: [id] });
    await call("workflowWrite", "update", { args: [chat.id, { title }] });
  };

  const shortProjectName = "测试用文件夹";
  const longProjectName =
    "Release planning and verification across the desktop workspaces";
  const shortChatName = "短对话";
  const longChatName =
    "Review a long conversation title across the sidebar in a narrow desktop window";
  const shortProjectId = await importProject(shortProjectName, "short-project");
  await importProject(longProjectName, "long-project");
  await createChat(shortProjectId, shortChatName);
  await createChat(shortProjectId, longChatName);

  const sidebar = page.locator(".app-sidebar");
  const project = (name) =>
    sidebar.locator(".project-row").filter({ hasText: name });
  const shortProject = project(shortProjectName);
  const longProject = project(longProjectName);
  const shortProjectButton = shortProject.locator(".project-select");
  const chat = (name) =>
    sidebar
      .locator(".project-conversations .conversation-row")
      .filter({ hasText: name });
  const shortChat = chat(shortChatName);
  const longChat = chat(longChatName);
  const title = (row) => row.locator(".yomni-sidebar-overflow-title");
  const clip = (row) => row.locator(".yomni-sidebar-overflow-clip");
  const text = (row) => row.locator(".yomni-sidebar-overflow-text");
  const menu = (row) => row.locator(":scope > .yomni-menu-trigger");
  const idle = async () => {
    await page.mouse.move(650, 100);
    await page.evaluate(() => document.activeElement?.blur());
  };
  const titleGap = (row, control) =>
    row.evaluate((element, selector) => {
      const controlBox = element
        .querySelector(selector)
        .getBoundingClientRect();
      const titleBox = element
        .querySelector(".yomni-sidebar-overflow-title")
        .getBoundingClientRect();
      return controlBox.left - titleBox.right;
    }, control);
  const expectFullTitle = async (row) => {
    await expect(title(row)).not.toHaveAttribute("data-overflow", "");
    await expect(clip(row)).toHaveCSS("mask-image", "none");
  };

  await expect(shortProjectButton).toBeVisible();
  if ((await shortProjectButton.getAttribute("aria-expanded")) === "false")
    await shortProjectButton.click();
  await expect(longChat).toBeVisible();
  await resizeNativeWorkbench(app, page, 920, 720);
  const handle = page.locator(".sidebar-resize-handle");
  for (let index = 0; index < 8; index++) await handle.press("ArrowLeft");
  await expect.poll(async () => (await sidebar.boundingBox()).width).toBe(290);

  for (const label of [
    sidebar.locator(".app-sidebar-new").first(),
    sidebar.locator(".yomni-sidebar-navigation-button[data-workbench-id]").first(),
    shortProjectButton,
  ]) {
    await expect(label).toHaveCSS("font-size", "14px");
    await expect(label).toHaveCSS("font-weight", "430");
    await expect(label).toHaveCSS("line-height", "21px");
  }
  await expect(text(shortChat)).toHaveCSS("font-size", "14px");
  await expect(text(shortChat)).toHaveCSS("line-height", "20px");
  await expect(shortChat.locator(".conversation")).toHaveCSS("height", "30px");
  const heading = sidebar.locator(".yomni-animated-sidebar-group-label").first();
  await expect(heading).toHaveCSS("font-size", "14px");
  await expect(heading).toHaveCSS("font-weight", "500");
  await expect(heading).toHaveCSS("line-height", "21px");

  await nativeServiceCall(page, "appearance", "setMode", { mode: "light" });
  await idle();
  await expectFullTitle(shortProject);
  await expectFullTitle(shortChat);
  await expect(title(longProject)).toHaveAttribute("data-overflow", "");
  await expect(title(longChat)).toHaveAttribute("data-overflow", "");
  const fade = (row) =>
    clip(row).evaluate((element) => getComputedStyle(element).maskImage);
  assert.equal(await fade(longProject), await fade(longChat));
  assert.notEqual(await fade(longChat), "none");
  await sidebar.screenshot({ path: join(artifacts, "light-idle.png") });

  for (const row of [longProject, longChat]) {
    const restingWidth = (await title(row).boundingBox()).width;
    const menuButton = menu(row);
    await row.hover();
    await expect(menuButton).toHaveCSS("opacity", "1");
    assert.ok((await title(row).boundingBox()).width < restingWidth);
    assert.ok((await titleGap(row, ":scope > .yomni-menu-trigger")) >= 3);
    await expect(text(row)).toHaveCSS("animation-iteration-count", "1");
    const endOffset = await text(row).evaluate(async (element) => {
      const animation = element.getAnimations()[0];
      await animation.finish();
      return new DOMMatrixReadOnly(getComputedStyle(element).transform).m41;
    });
    assert.ok(endOffset < -20);
    await menuButton.click();
    await expect(menuButton).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await expect(menuButton).toHaveAttribute("aria-expanded", "false");
    await idle();
    await expect(text(row)).toHaveCSS("transform", "none");
  }

  await shortChat.hover();
  await menu(shortChat).click();
  await page
    .getByRole("menuitem", { name: /^(Mark as unread|标记为未读)$/ })
    .click();
  await idle();
  await expect(shortChat.locator(".conversation-unread-marker")).toBeVisible();
  await expectFullTitle(shortChat);
  assert.ok((await titleGap(shortChat, ".sidebar-row-status")) >= 3);
  await shortProjectButton.click();
  await idle();
  await expect(shortProject.locator(".project-unread-marker")).toBeVisible();
  await expectFullTitle(shortProject);
  assert.ok((await titleGap(shortProject, ".sidebar-row-status")) >= 3);

  await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
  await sidebar.screenshot({ path: join(artifacts, "dark-unread.png") });
  await handle.press("Tab");
  await menu(shortProject).press("Enter");
  await expect(menu(shortProject)).toHaveAttribute("aria-expanded", "true");
  await expect(menu(shortProject)).toHaveCSS("opacity", "1");
  const popover = page
    .locator(".yomni-popover-morph")
    .filter({ has: page.getByRole("menu") });
  await expect(popover).toHaveCSS("opacity", "1");
  await expect(popover).toHaveCSS("clip-path", "none");
  await page.screenshot({
    path: join(artifacts, "dark-keyboard-menu.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await expect(menu(shortProject)).toHaveAttribute("aria-expanded", "false");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await longProject.hover();
  await expect(text(longProject)).toHaveCSS("animation-name", "none");
  await expect(clip(longProject)).not.toHaveCSS("mask-image", "none");
  assert.deepEqual(errors, []);
  console.log(
    `Sidebar title, status, and menu checks passed. Screenshots: ${artifacts}`,
  );
} finally {
  await app.close();
}
