import { _electron as electron, expect } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { workbenchPage, nativeServiceCall } from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";
const workspace = fileURLToPath(new URL("../../../../", import.meta.url));
const appRoot = join(workspace, "apps/desktop");
const artifacts = join(
  appRoot,
  "artifacts/desktop",
  "assistant-avatars-" + Date.now(),
);
const data = join(artifacts, "profile");
await mkdir(data, { recursive: true });
const plugins = await prepareBundledPlugins();
const config = join(artifacts, "default.yml");
await writeFile(
  config,
  (await readFile(join(appRoot, "config/default.yml"), "utf8")).replace(
    "yomni.user-accounts: { enabled: true }",
    "yomni.user-accounts: { enabled: false }",
  ),
);
const bootstrap = join(artifacts, "bootstrap.mjs");
await writeFile(
  bootstrap,
  "import {app} from 'electron';\napp.setPath('userData'," +
    JSON.stringify(data) +
    ");\nawait import(" +
    JSON.stringify(pathToFileURL(join(appRoot, "out/main/index.js")).href) +
    ");\n",
);
const env = {
  ...process.env,
  YOMNI_DATA_DIR: data,
  YOMNI_DEFAULT_CONFIG: config,
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.YOMNI_DEV_BRIDGE_DIR;
delete env.YOMNI_CONFIG;
let application, page;
const errors = [],
  logs = [],
  checks = [];
const record = (value) => {
  checks.push(value);
  console.log(value);
};
try {
  application = await electron.launch({
    args: [bootstrap],
    cwd: appRoot,
    env,
    timeout: 60000,
  });
  application.process().stderr?.on("data", (value) => logs.push(String(value)));
  page = await workbenchPage(application);
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type()))
      logs.push(message.text());
  });
  await page.evaluate(() => localStorage.setItem("yomni.locale", "zh-CN"));
  await nativeServiceCall(page, "appearance", "setMode", { mode: "light" });
  await page.reload();
  await page
    .locator(".workspace-mode-switch")
    .filter({ visible: true })
    .first()
    .getByRole("tab", { name: "伙伴", exact: true })
    .click();
  await expect(page.locator(".assistant-plugin-content")).toBeVisible();
  record(
    "Assistant mode opens in the real native workbench with isolated data",
  );
  const sidebar = page.locator(".yomni-assistant-list");
  await sidebar.locator(".yomni-assistant-list-heading button").click();
  const dialog = page.locator(".yomni-assistant-settings-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("名称", { exact: true }).fill("音乐搭档");
  await dialog.getByRole("button", { name: "选择头像", exact: true }).click();
  const popup = page.locator(".yomni-bird-picker");
  await expect(popup).toBeVisible();
  await expect(popup.getByRole("radio")).toHaveCount(12);
  await expect
    .poll(() =>
      popup
        .locator("img")
        .evaluateAll((images) =>
          images.every((img) => img.complete && img.naturalWidth > 0),
        ),
    )
    .toBe(true);
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(artifacts, "avatar-create-light.png") });
  await page.keyboard.press("Escape");
  await expect(popup).not.toBeVisible();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "选择头像", exact: true }).click();
  await popup.getByRole("radio", { name: "音乐家", exact: true }).click();
  const musicianSrc = await dialog
    .locator(".yomni-bird-avatar")
    .getAttribute("src");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  const contact = sidebar
    .locator(".yomni-assistant-list-item")
    .filter({ hasText: "音乐搭档" });
  await expect(contact).toBeVisible();
  await expect(contact.locator("img")).toHaveAttribute("src", musicianSrc);
  await expect(
    page.locator(".assistant-plugin-native img.yomni-bird-avatar").first(),
  ).toHaveAttribute("src", musicianSrc);
  record(
    "Create with selected avatar; 12 assets loaded; nested Escape closes picker only; sidebar and chat agree",
  );
  const badge = page.locator(".yomni-identity-badge");
  const showBadge = async () => {
    if (!(await badge.isVisible()))
      await page
        .locator(".assistant-controls")
        .getByRole("button", { name: "概览", exact: true })
        .click();
    await expect(badge).toBeVisible();
  };
  await showBadge();
  await expect(badge.locator("strong")).toHaveText("音乐搭档");
  await expect(badge.locator("img")).toHaveAttribute("src", musicianSrc);
  const overviewButton = page
    .locator(".assistant-controls")
    .getByRole("button", { name: "概览", exact: true });
  await expect(overviewButton).toHaveText("");
  await overviewButton.hover();
  await expect(
    page.getByRole("tooltip", { name: "概览", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: join(artifacts, "overview-icon-tooltip-light.png"),
  });
  await page.mouse.move(350, 200);
  await page.screenshot({ path: join(artifacts, "badge-light.png") });
  await badge.getByRole("button", { name: "个人档案", exact: true }).click();
  const profilePanel = page.locator(".yomni-assistant-profile");
  await expect(profilePanel).toBeVisible();
  await profilePanel
    .getByRole("button", { name: "选择头像", exact: true })
    .click();
  await popup.getByRole("radio", { name: "侦探", exact: true }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(
    popup.getByRole("radio", { name: "巫师", exact: true }),
  ).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Enter");
  await expect(popup).not.toBeVisible();
  const wizardSrc = await profilePanel
    .locator(".yomni-assistant-identity-editor img")
    .getAttribute("src");
  await profilePanel.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    profilePanel.locator(".yomni-assistant-profile-identity img"),
  ).toHaveAttribute("src", wizardSrc);
  await expect(contact.locator("img")).toHaveAttribute("src", wizardSrc);
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(artifacts, "avatar-profile-light.png") });
  await profilePanel
    .getByRole("button", { name: "返回聊天", exact: true })
    .click();
  await page.reload();
  await expect(page.locator(".assistant-plugin-content")).toBeVisible();
  await expect(contact.locator("img")).toHaveAttribute("src", wizardSrc);
  await expect(
    page.locator(".assistant-plugin-native img.yomni-bird-avatar").first(),
  ).toHaveAttribute("src", wizardSrc);
  record(
    "Keyboard selection, save and page reload retain avatar in sidebar, profile and native chat",
  );
  await showBadge();
  await expect(badge.locator("img")).toHaveAttribute("src", wizardSrc);
  await page.screenshot({ path: join(artifacts, "avatar-chat-light.png") });
  await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
  await page.waitForTimeout(350);
  await page.screenshot({ path: join(artifacts, "avatar-chat-dark.png") });
  await resizeNativeWorkbench(application, page, 800, 680);
  await page.waitForTimeout(300);
  await expect(badge).toBeVisible();
  assert.equal(
    await badge.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth;
    }),
    true,
  );
  await page.screenshot({ path: join(artifacts, "badge-dark-narrow.png") });
  await resizeNativeWorkbench(application, page, 1180, 820);
  await showBadge();
  await badge.getByRole("button", { name: "个人档案", exact: true }).click();
  await profilePanel
    .getByRole("button", { name: "选择头像", exact: true })
    .click();
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(artifacts, "avatar-picker-dark.png") });
  await resizeNativeWorkbench(application, page, 800, 680);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(artifacts, "avatar-picker-narrow.png") });
  assert.equal(
    await popup.evaluate((node) => {
      const bounds = node.getBoundingClientRect();
      return (
        bounds.left >= 0 &&
        bounds.right <= innerWidth &&
        bounds.bottom <= innerHeight
      );
    }),
    true,
  );
  await page.keyboard.press("Escape");
  await profilePanel
    .getByRole("button", { name: "返回聊天", exact: true })
    .click();
  await sidebar.locator(".yomni-assistant-list-heading button").click();
  await dialog.getByRole("button", { name: "选择头像", exact: true }).click();
  await page.waitForTimeout(200);
  await page.screenshot({
    path: join(artifacts, "avatar-create-dark-narrow.png"),
  });
  await page.keyboard.press("Escape");
  await expect(popup).not.toBeVisible();
  await expect(dialog).toBeVisible();
  await expect(popup).toHaveCount(0);
  await dialog.getByLabel("名称", { exact: true }).click();
  await expect(dialog.getByLabel("名称", { exact: true })).toBeFocused();
  await page.mouse.move(20, 20);
  await expect(page.locator(".yomni-tooltip")).not.toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  record(
    "Light and dark chat/profile/picker, narrow window, dialog cancellation and popup bounds verified",
  );
  const savedCount = await sidebar
    .locator(".yomni-assistant-list-item")
    .count();
  await showBadge();
  await badge.getByRole("button", { name: "个人档案", exact: true }).click();
  await profilePanel
    .getByRole("button", { name: "选择头像", exact: true })
    .click();
  await popup.getByRole("radio", { name: "海盗", exact: true }).click();
  await profilePanel
    .getByRole("button", { name: "返回聊天", exact: true })
    .click();
  await expect(contact.locator("img")).toHaveAttribute("src", wizardSrc);
  await page.evaluate(() => localStorage.setItem("yomni.locale", "en"));
  await nativeServiceCall(page, "appearance", "setMode", { mode: "light" });
  await resizeNativeWorkbench(application, page, 1180, 820);
  await page.reload();
  await expect(sidebar).toBeVisible();
  await sidebar.locator(".yomni-assistant-list-heading button").click();
  await dialog
    .getByRole("button", { name: "Choose avatar", exact: true })
    .click();
  await expect(
    popup.getByRole("radio", { name: "Astronaut", exact: true }),
  ).toBeVisible();
  await page.mouse.move(1100, 30);
  await page.waitForTimeout(500);
  await page.screenshot({
    path: join(artifacts, "avatar-create-light-en.png"),
  });
  await popup.getByRole("radio", { name: "Explorer", exact: true }).click();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(sidebar.locator(".yomni-assistant-list-item")).toHaveCount(
    savedCount,
  );
  record(
    "English picker and dialog verified; leaving an unsaved profile and cancelling creation preserve saved identities",
  );
  const nativeWindow = await application.browserWindow(page);
  await nativeWindow.evaluate((window) => window.close());
  const closeDialog = page.getByRole("dialog");
  await expect(closeDialog).toBeVisible();
  await page.screenshot({
    path: join(artifacts, "close-without-accounts.png"),
  });
  await closeDialog
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await expect(closeDialog).not.toBeVisible();
  record(
    "Workspace close policy opens and cancels normally with the optional account plugin disabled",
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(
    logs.filter((value) =>
      /Service binding unavailable|Frontend service must be a declared data service/.test(
        value,
      ),
    ),
    [],
  );
  console.log(JSON.stringify({ artifacts, checks }));
} catch (error) {
  console.error(error);
  if (page && !page.isClosed())
    await page
      .screenshot({ path: join(artifacts, "failure.png") })
      .catch(() => {});
  throw error;
} finally {
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify({ checks, errors, logs }, null, 2),
  );
  if (application) {
    const child = application.process();
    await Promise.race([
      application.evaluate(({ app }) => app.exit(0)).catch(() => {}),
      new Promise((done) => setTimeout(done, 2000)),
    ]);
    if (child.exitCode === null) {
      await promisify(execFile)(
        "taskkill",
        ["/PID", String(child.pid), "/T", "/F"],
        { windowsHide: true },
      ).catch(() => {});
    }
  }
}
