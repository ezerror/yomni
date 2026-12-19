import { _electron as electron, expect } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, stringify } from "yaml";
import { localAuthFixture } from "./local-auth-fixture.mjs";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import {
  expectNativeWorkbenchViewport,
  resizeNativeWorkbench,
} from "./native-window.mjs";
import {
  nativeContributionCall,
  nativeServiceCall,
  prepareAccount,
  openFirstBot,
  workbenchPage,
} from "./native-services.mjs";

const desktop = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const artifacts = join(
  desktop,
  "artifacts/desktop",
  `workspace-modes-${Date.now()}`,
);
const profile = join(artifacts, "profile");
await mkdir(profile, { recursive: true });
const plugins = await prepareBundledPlugins();
const fixture = await localAuthFixture();
const config = parse(
  await readFile(join(desktop, "config/default.yml"), "utf8"),
);
config.profiles.default.plugins["yomni.user-accounts"].config = fixture.config;
const configFile = join(artifacts, "fixture.yml");
await writeFile(configFile, stringify(config));
const env = {
  ...process.env,
  YOMNI_DATA_DIR: profile,
  YOMNI_DEFAULT_CONFIG: configFile,
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.YOMNI_DEV_BRIDGE_DIR;
delete env.YOMNI_CONFIG;
const result = {
  artifacts,
  checks: [],
  screenshots: [],
  pageErrors: [],
  consoleErrors: [],
  mainLogs: [],
};
let app, page;
const brand = () => page.locator(".app-sidebar-brand .app-sidebar-logo");
const bots = () => page.locator(".yomni-assistant-list");
const projects = () => page.locator(".project-picker").first();
const botPanel = () => page.locator(".assistant-plugin-content");
const add = () =>
  bots().getByRole("button", { name: /新建伙伴或群聊|New bot or group/ });
const accountMenu = () =>
  page.locator(".yomni-status-bar:visible .account-menu button[aria-haspopup]");
const capture = async (name, keepPointer = false) => {
  if (!keepPointer) await page.mouse.move(600, 20);
  await page.waitForTimeout(500);
  const path = join(artifacts, `${name}.png`);
  await page.screenshot({ path, animations: "disabled" });
  result.screenshots.push(path);
};
const groupGeometry = (button) =>
  button.evaluate((element) => {
    const row = element.parentElement.getBoundingClientRect();
    const title = element
      .querySelector(".yomni-sidebar-overflow-text")
      .getBoundingClientRect();
    return { rowHeight: row.height, titleInset: title.x - row.x };
  });
const appearance = async (locale, mode, width = 1180) => {
  await nativeServiceCall(page, "appearance", "setMode", { mode });
  await page.evaluate(
    ({ locale, mode }) => {
      localStorage.setItem("yomni.locale", locale);
      const theme = JSON.parse(localStorage.getItem("yomni.theme") || "{}");
      localStorage.setItem("yomni.theme", JSON.stringify({ ...theme, mode }));
    },
    { locale, mode },
  );
  await resizeNativeWorkbench(app, page, width, 820);
  await page.reload();
  await expect(bots()).toBeVisible({ timeout: 45000 });
  await expect(page.locator(".desktop-appearance").first()).toHaveAttribute(
    "data-theme",
    mode,
  );
};
const sharedShell = async () => {
  await expect(page.locator(".application-layout")).toHaveCount(1);
  await expect(page.locator(".yomni-chat-app")).toHaveCount(1);
  const sidebar = page.locator(".app-sidebar");
  await expect(brand()).toBeVisible();
  await expect(
    sidebar.getByRole("button", { name: "搜索对话", exact: true }),
  ).toBeVisible();
  await expect(sidebar.locator(".app-sidebar-new")).toBeVisible();
  await expect(
    sidebar.getByRole("button", { name: "插件", exact: true }),
  ).toBeVisible();
  const connectors = sidebar.getByRole("button", { name: "连接器", exact: true });
  const more = sidebar.locator(".app-sidebar-workbenches .yomni-navigation-disclosure");
  const expand = !await connectors.isVisible() && await more.getAttribute("aria-expanded") === "false";
  if (expand) await more.click();
  await expect(connectors).toBeVisible();
  if (expand) await more.click();
  await expect(accountMenu()).toBeVisible();
  return sidebar;
};
try {
  app = await electron.launch({
    args: [desktop],
    env,
    cwd: desktop,
    timeout: 60000,
  });
  for (const stream of [app.process().stdout, app.process().stderr])
    stream?.on("data", (chunk) => result.mainLogs.push(String(chunk)));
  page = await workbenchPage(app);
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => result.pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") result.consoleErrors.push(message.text());
  });
  await prepareAccount(page, fixture.credentials);
  await expect(bots()).toBeVisible({ timeout: 60000 });
  await appearance("zh-CN", "dark");
  await expect(page.locator(".workspace-mode-switch")).toHaveCount(0);
  await expect(page.locator(".project-picker").first()).toBeVisible();
  const codeSidebar = await sharedShell();
  const projectPath = join(artifacts, "sidebar-project");
  await mkdir(projectPath);
  await nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    "projectOperations",
    "importDirectory",
    {
      path: projectPath,
      displayName: "Sidebar project",
    },
  );
  const project = codeSidebar.getByRole("button", {
    name: "Sidebar project",
    exact: true,
  });
  await expect(project).toBeVisible();
  const projectGeometry = await groupGeometry(project);
  const navigationLabel = codeSidebar.getByRole("button", {
    name: "插件",
    exact: true,
  });
  const newChat = codeSidebar.locator(".app-sidebar-new").first();
  for (const property of [
    "font-family",
    "font-size",
    "font-weight",
    "line-height",
    "color",
  ]) {
    const expected = await navigationLabel.evaluate(
      (button, property) => getComputedStyle(button).getPropertyValue(property),
      property,
    );
    await expect(newChat).toHaveCSS(property, expected);
  }
  await capture("coding-dark-zh");
  await project.hover();
  await capture("coding-project-hover-dark", true);
  await page.evaluate(() => {
    const shell = document.querySelector(".application-layout");
    const sidebar = document.querySelector(".app-sidebar");
    const groups = [".yomni-assistant-list", ".project-select", ".yomni-status-bar"]
      .map(selector => sidebar.ownerDocument.querySelector(selector));
    if (groups.some(group => !group)) throw Error("Missing initial workspace controls");
    const audit = {
      frames: 0,
      emptyFrames: 0,
      emptyContentFrames: 0,
      replaced: false,
      observer: null,
      frame: 0,
    };
    audit.observer = new MutationObserver(() => {
      if (!shell.isConnected || !sidebar.isConnected || groups.some(group => !group.isConnected))
        audit.replaced = true;
    });
    audit.observer.observe(document.body, { childList: true, subtree: true });
    const sample = () => {
      audit.frames++;
      if (!document.querySelector(".application-layout")) audit.emptyFrames++;
      if (
        !document.querySelector(
          ".yomni-chat-app-main .content-slot, .yomni-chat-app-main .assistant-plugin-content",
        )
      )
        audit.emptyContentFrames++;
      audit.frame = requestAnimationFrame(sample);
    };
    audit.frame = requestAnimationFrame(sample);
    globalThis.__modeTransitionAudit = audit;
  });

  const toggle = bots().locator(".yomni-animated-sidebar-group-label");
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.press("Enter");
  await expect(bots().locator(".yomni-assistant-list-item").first()).toBeVisible();
  await toggle.press("Enter");
  await expect(bots().locator(".yomni-assistant-list-item")).toHaveCount(0);
  await expect(project).toBeVisible();
  await toggle.press("Enter");
  await add().press("Enter");
  await expect(page.getByRole("menuitem", { name: "新建群聊" })).toBeVisible();
  await capture("create-menu-dark-zh");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await openFirstBot(page);
  await expect(project).toBeVisible();
  const sidebar = await sharedShell();
  const bot = sidebar.locator(".yomni-assistant-list-item").first();
  await expect(bot).toHaveCSS("font-size", "14px");
  await expect(bot).toHaveCSS("font-weight", "430");
  await expect(bot).toHaveCSS("line-height", "21px");
  expect(await groupGeometry(bot)).toEqual(projectGeometry);
  const botRow = bot.locator("..");
  const botMenu = botRow.getByRole("button", { name: /^伙伴操作:/ });
  await expect(botRow.locator(".yomni-sidebar-group-toggle")).toHaveCount(0);
  await expect(botRow).toHaveCSS("height", "30px");
  await expect(bot).toHaveAttribute("aria-expanded", "true");
  const botBounds = await bot.boundingBox();
  const projectBounds = await project.boundingBox();
  expect(botBounds.x).toBe(projectBounds.x);
  expect(botBounds.width).toBe(projectBounds.width);
  await capture("assistant-dark-zh");
  await expect(botMenu).toHaveCSS("opacity", "0");
  await bot.hover();
  await expect(botMenu).toHaveCSS("opacity", "1");
  await capture("assistant-row-hover-dark", true);
  await bot.click();
  await expect(bot).toHaveAttribute("aria-expanded", "false");
  await bot.press("Enter");
  await expect(bot).toHaveAttribute("aria-expanded", "true");
  await sidebar.getByRole("button", { name: "插件", exact: true }).click();
  await expect(page.locator(".plugins-workbench")).toBeVisible();
  await sharedShell();
  await capture("assistant-plugins-navigation");
  await bot.hover();
  await botRow.locator(".yomni-sidebar-group-action").click();
  await expect(page.locator(".plugins-workbench:visible")).toHaveCount(0);
  await expect(page.locator(".assistant-plugin-native")).toBeVisible();
  await bot.hover();
  await botMenu.click();
  await page.getByRole("menuitem", { name: "个人档案", exact: true }).click();
  await expect(page.locator(".yomni-assistant-profile")).toBeVisible();
  await sharedShell();
  await capture("assistant-profile");
  await bot.hover();
  await botRow.locator(".yomni-sidebar-group-action").click();
  await expect(page.locator(".yomni-assistant-profile:visible")).toHaveCount(0);
  await expect(page.locator(".assistant-plugin-native")).toBeVisible();
  await accountMenu().click();
  await expect(
    page.getByRole("menuitem", { name: /^(设置|Settings)/ }),
  ).toBeVisible();
  await capture("assistant-account-menu");
  await page.keyboard.press("Escape");
  await sidebar.getByRole("button", { name: "搜索对话", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await capture("assistant-search-menu");
  await page.keyboard.press("Escape");
  result.checks.push(
    "Assistant mode keeps the shared brand, search dialog, new chat, navigation and account menu",
  );
  for (let round = 0; round < 4; round++) {
    await newChat.click();
    await expect(botPanel()).toHaveCount(0);
    await expect(project).toBeVisible();
    await bot.press("Enter");
    await expect(botPanel()).toBeVisible();
  }
  result.transition = await page.evaluate(() => {
    const audit = globalThis.__modeTransitionAudit;
    audit.observer.disconnect();
    cancelAnimationFrame(audit.frame);
    return {
      frames: audit.frames,
      emptyFrames: audit.emptyFrames,
      emptyContentFrames: audit.emptyContentFrames,
      replaced: audit.replaced,
    };
  });
  expect(result.transition.replaced).toBe(false);
  expect(result.transition.emptyFrames).toBe(0);
  expect(result.transition.emptyContentFrames).toBe(0);
  result.checks.push(
    "The same application shell and sidebar remain mounted through cold and repeated mode switches, with zero blank frames",
  );
  await page.reload();
  await expect(botPanel()).toBeVisible();
  await sharedShell();
  await expect(project).toBeVisible();
  const sectionOrder = () =>
    page.locator(".sidebar-section").evaluateAll((sections) =>
      sections
        .filter((item) =>
          item.querySelector(".yomni-assistant-list,.project-picker"),
        )
        .sort(
          (a, b) => a.getBoundingClientRect().y - b.getBoundingClientRect().y,
        )
        .map((item) =>
          item.querySelector(".project-picker") ? "projects" : "bots",
        ),
    );
  await toggle.dragTo(project);
  await expect.poll(sectionOrder).toEqual(["projects", "bots"]);
  await page.reload();
  await expect(botPanel()).toBeVisible();
  await expect.poll(sectionOrder).toEqual(["projects", "bots"]);
  await toggle.dragTo(
    projects().locator(".yomni-animated-sidebar-group-label"),
  );
  await expect.poll(sectionOrder).toEqual(["bots", "projects"]);
  result.checks.push(
    "Dragging the Bots heading changes the order and survives reload",
  );
  await project.hover();
  await page
    .locator(".project-tree")
    .filter({ hasText: "Sidebar project" })
    .locator(".project-new")
    .click();
  await expect(botPanel()).toHaveCount(0);
  await expect(bots()).toBeVisible();
  await add().click();
  await page.getByRole("menuitem", { name: "新建伙伴" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("名称", { exact: true }).fill("Reviewer");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(bots().getByText("Reviewer", { exact: true })).toBeVisible();
  await newChat.click();
  await expect(botPanel()).toHaveCount(0);
  await add().click();
  await page.getByRole("menuitem", { name: "新建群聊" }).click();
  await expect(page.locator(".yomni-group-editor")).toBeVisible();
  const editor = page.locator(".yomni-group-editor");
  await editor.getByLabel("群名称", { exact: true }).fill("Design review");
  for (const name of ["My companion", "Reviewer"])
    await editor.getByRole("button", { name, exact: true }).click();
  await capture("group-editor-dark");
  await editor.getByRole("button", { name: "创建群聊", exact: true }).click();
  const group = page.getByRole("region", {
    name: "Design review",
    exact: true,
  });
  await expect(group).toBeVisible();
  await newChat.click();
  await expect(botPanel()).toHaveCount(0);
  await bots()
    .getByRole("button", { name: "Design review", exact: true })
    .click();
  await expect(group).toBeVisible();
  await capture("group-reopened-dark");
  result.checks.push(
    "Created a companion and group, returned to projects and reopened the same group",
  );
  await newChat.click();
  await expect(botPanel()).toHaveCount(0);
  await appearance("en", "light");
  await expect(project).toBeVisible();
  await add().click();
  await expect(
    page.getByRole("menuitem", { name: "New companion" }),
  ).toBeVisible();
  await capture("create-menu-light-en");
  await page.keyboard.press("Escape");
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  await bot.click();
  await expect(botPanel()).toBeVisible();
  await capture("assistant-light-en");
  await appearance("zh-CN", "light", 790);
  await expect(botPanel()).toBeVisible();
  await sharedShell();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
  ).toBe(false);
  await capture("assistant-light-zh-narrow");
  await page.getByRole("button", { name: "收起侧边栏", exact: true }).click();
  await expect(page.locator(".activity-bar:visible")).toHaveCount(1);
  await expect(page.locator(".activity-bar:visible")).toHaveCSS(
    "width",
    "52px",
  );
  await expect
    .poll(async () => {
      const main = await page
        .locator(".application-layout > .shell > .yomni-chat-app-main")
        .boundingBox();
      return main?.x;
    })
    .toBe(52);
  await expect(page.locator(".yomni-assistant-list:visible")).toHaveCount(0);
  await capture("assistant-sidebar-collapsed");
  await page
    .locator(".activity-bar")
    .getByRole("button", { name: "新对话", exact: true })
    .click();
  await sharedShell();
  await expect(page.locator(".yomni-assistant-list")).toBeVisible();
  await expect(project).toBeVisible();
  result.checks.push(
    "Shared collapse/restore keeps the project and bot sections accessible",
  );
  result.checks.push(
    "Compact control and both workspaces fit a narrow window without horizontal page overflow",
  );
  await resizeNativeWorkbench(app, page, 1400, 900);
  await capture("native-window-expanded");
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find((candidate) =>
      candidate.webContents.getURL().endsWith("/index.html"),
    );
    window.maximize();
  });
  await expectNativeWorkbenchViewport(app, page);
  await capture("native-window-maximized");
  await resizeNativeWorkbench(app, page, 1180, 820);
  await expect(page.locator(".conversation-tab-topbar").first()).toHaveCSS("app-region", "drag");
  const appMenu = page.locator(".window-titlebar .yomni-menu-trigger");
  await expect(page.locator(".window-titlebar")).toHaveCSS("app-region", "no-drag");
  await appMenu.click();
  await expect(page.getByRole("menuitem", {name:"文件", exact:true})).toBeVisible();
  await page.keyboard.press("Escape");
  result.checks.push(
    "Native resizing, maximizing and restoring keep the renderer fitted to the full client area",
  );
  expect(result.pageErrors).toEqual([]);
  expect(result.consoleErrors).toEqual([]);
  result.passed = true;
  if (process.argv.includes("--preview")) {
    await appearance("zh-CN", "dark");
    await expectNativeWorkbenchViewport(app, page);
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(
        (window) =>
          window.webContents.getURL().startsWith("yomni-application:") &&
          window.webContents.getURL().includes("index.html"),
      );
      window?.setTitle("Yomni 统一侧栏预览");
      window?.show();
      window?.focus();
    });
    await capture("preview-assistant-dark-zh");
    console.log("PREVIEW_READY", JSON.stringify({ artifacts }));
    await writeFile(
      join(artifacts, "result.json"),
      JSON.stringify(result, null, 2),
    );
    console.log(JSON.stringify(result, null, 2));
    await new Promise((resolve) => app.on("close", resolve));
  }
} catch (error) {
  result.passed = false;
  result.error = String(error.stack ?? error);
  page ??= app?.windows()[0];
  if (page) {
    await capture("failure").catch(() => {});
    await writeFile(
      join(artifacts, "failure-dom.html"),
      await page.content(),
    ).catch(() => {});
  }
  process.exitCode = 1;
} finally {
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  console.log(JSON.stringify(result, null, 2));
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {});
  await fixture.close();
}
process.exit(process.exitCode ?? 0);
