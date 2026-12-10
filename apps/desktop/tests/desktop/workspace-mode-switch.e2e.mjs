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
  selectWorkspaceMode,
  workspaceModeTrigger,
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
const switcher = () => workspaceModeTrigger(page);
const menu = () => page.getByRole("menu", { name: /^(切换工作区|Switch workspace)/ });
const option = (name) => menu().getByRole("menuitemradio", { name, exact: true });
const choose = (name) => selectWorkspaceMode(page, name);
const accountMenu = () => page.locator(".yomni-status-bar:visible .account-menu button[aria-haspopup]");
const capture = async (name, keepPointer = false) => {
  if (!keepPointer) await page.mouse.move(600, 20);
  await page.waitForTimeout(500);
  const path = join(artifacts, `${name}.png`);
  await page.screenshot({ path, animations: "disabled" });
  result.screenshots.push(path);
};
const selected = async (name) => {
  await expect(switcher()).toHaveText(name);
  await expect(switcher()).toHaveAccessibleName(new RegExp(`${name}$`));
  await expect(switcher().locator(".yomni-brand-wordmark")).toHaveCSS(
    "width",
    "56px",
  );
  const artwork = switcher().locator("svg.workspace-mode-wordmark");
  await expect(artwork).toBeVisible();
  await expect(artwork).toHaveCSS("height", "16.5px");
  await expect(artwork).toHaveAttribute("aria-hidden", "true");
  await expect(artwork.locator("rect")).toHaveCount(
    name === "Yomni Bots" ? 2 : 0,
  );
  const theme = await page
    .locator(".desktop-appearance")
    .first()
    .getAttribute("data-theme");
  const accent = artwork
    .locator('[fill^="var(--yomni-workspace-wordmark-accent"]')
    .first();
  await expect(accent).toHaveCSS(
    "fill",
    theme === "dark" ? "rgb(172, 167, 255)" : "rgb(65, 65, 253)",
  );
};
const groupGeometry = (button) =>
  button.evaluate((element) => {
    const row = element.parentElement.getBoundingClientRect();
    const title = element.querySelector(".yomni-sidebar-overflow-text").getBoundingClientRect();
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
  await expect(switcher()).toBeVisible({ timeout: 45000 });
  await expect(page.locator(".desktop-appearance").first()).toHaveAttribute(
    "data-theme",
    mode,
  );
};
const sharedShell = async () => {
  await expect(page.locator(".application-layout")).toHaveCount(1);
  await expect(page.locator(".yomni-chat-app")).toHaveCount(1);
  const sidebar = page.locator(".app-sidebar");
  await expect(sidebar.locator(".yomni-animated-sidebar-header .workspace-mode-logo")).toBeVisible();
  await expect(
    sidebar.getByRole("button", { name: "搜索对话", exact: true }),
  ).toBeVisible();
  await expect(
    sidebar.locator(".app-sidebar-new"),
  ).toBeVisible();
  await expect(
    sidebar.getByRole("button", { name: "插件", exact: true }),
  ).toBeVisible();
  await expect(
    sidebar.getByRole("button", { name: "连接器", exact: true }),
  ).toBeVisible();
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
  await expect(switcher()).toBeVisible({ timeout: 60000 });
  await appearance("zh-CN", "dark");
  await selected("Yomni Code");
  await expect(page.locator(".project-picker").first()).toBeVisible();
  const codeSidebar = await sharedShell();
  const projectPath = join(artifacts, "sidebar-project");
  await mkdir(projectPath);
  await nativeContributionCall(page, ["yomni.app-shell.workspace"], "projectOperations", "importDirectory", {
    path: projectPath,
    displayName: "Sidebar project",
  });
  const project = codeSidebar.getByRole("button", { name: "Sidebar project", exact: true });
  await expect(project).toBeVisible();
  const projectGeometry = await groupGeometry(project);
  const navigationLabel = codeSidebar.getByRole("button", { name: "插件", exact: true });
  const newChat = codeSidebar.locator(".app-sidebar-new").first();
  for (const property of ["font-family", "font-size", "font-weight", "line-height", "color"]) {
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
    const audit = {
      frames: 0,
      emptyFrames: 0,
      emptyContentFrames: 0,
      replaced: false,
      observer: null,
      frame: 0,
    };
    audit.observer = new MutationObserver(() => {
      if (!shell.isConnected || !sidebar.isConnected) audit.replaced = true;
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

  await switcher().press("Enter");
  await expect(menu().getByRole("menuitemradio")).toHaveCount(2);
  await expect(page.locator(".workspace-mode-menu:visible")).toHaveCSS("width", "248px");
  await expect(option("Yomni Code")).toHaveCSS("min-height", "54px");
  await expect(option("Yomni Code")).toHaveAccessibleDescription("编写代码、调试和管理项目");
  await expect(option("Yomni Bots")).toHaveAccessibleDescription("与 Bot 对话、协作和处理任务");
  await expect(option("Yomni Code")).toHaveAttribute("aria-checked", "true");
  await expect(option("Yomni Bots")).toHaveAttribute("aria-checked", "false");
  await expect(option("Yomni Code")).toBeFocused();
  await capture("mode-menu-code-dark");
  const botsOption = option("Yomni Bots");
  await botsOption.hover();
  await expect(botsOption).toBeFocused();
  const menuPanel = menu();
  const popup = page.locator(".workspace-mode-menu:visible");
  await expect(menuPanel).toHaveCSS("padding", "3px");
  await expect(botsOption).toHaveCSS("border-radius", "10px");
  await expect(popup).toHaveCSS("border-radius", "14px");
  await expect(botsOption).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(option("Yomni Code")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await capture("mode-menu-hover-dark", true);
  await page.keyboard.press("ArrowUp");
  await expect(option("Yomni Code")).toBeFocused();
  await expect(botsOption).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await page.keyboard.press("Escape");
  await expect(menu()).toHaveCount(0);
  await expect(switcher()).toBeFocused();
  await choose("Yomni Bots");
  await selected("Yomni Bots");
  await expect(page.locator(".assistant-plugin-content")).toBeVisible();
  await expect(
    page.locator(".app-sidebar-work-scroll .yomni-assistant-list"),
  ).toBeVisible();
  await expect(page.locator(".project-picker:visible")).toHaveCount(0);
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
  await sidebar.locator(".app-sidebar-new").click();
  await expect(page.locator(".plugins-workbench:visible")).toHaveCount(0);
  await expect(page.locator(".assistant-plugin-native")).toBeVisible();
  await bot.hover();
  await botMenu.click();
  await page.getByRole("menuitem", { name: "个人档案", exact: true }).click();
  await expect(page.locator(".yomni-assistant-profile")).toBeVisible();
  await sharedShell();
  await capture("assistant-profile");
  await sidebar.locator(".app-sidebar-new").click();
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
  for (let round = 0; round < 3; round++) {
    await choose("Yomni Code");
    await expect(page.locator(".project-picker").first()).toBeVisible();
    await choose("Yomni Bots");
    await expect(page.locator(".yomni-assistant-list")).toBeVisible();
  }
  for (let round = 0; round < 4; round++) {
    await choose("Yomni Code");
    await choose("Yomni Bots");
  }
  await expect(menu()).toHaveCount(0);
  await expect(page.locator(".yomni-assistant-list")).toBeVisible();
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
  await selected("Yomni Bots");
  await expect(page.locator(".assistant-plugin-content")).toBeVisible();
  await sharedShell();
  result.checks.push(
    "The brand menu supports pointer selection, checked state, Escape and focus recovery; mode identity persists through reload",
  );

  await switcher().press("Enter");
  await expect(option("Yomni Code")).toBeFocused();
  await page.keyboard.press("Enter");
  await selected("Yomni Code");
  await expect(page.locator(".project-picker").first()).toBeVisible();
  await expect(page.locator(".workspace-mode-menu")).toHaveCount(0);
  await switcher().press("Enter");
  await expect(option("Yomni Code")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(option("Yomni Bots")).toBeFocused();
  await page.keyboard.press("Enter");
  await selected("Yomni Bots");
  result.checks.push(
    "Arrow keys and Enter switch the actual project and assistant workspaces",
  );

  await appearance("en", "light");
  await selected("Yomni Bots");
  await switcher().click();
  await expect(option("Yomni Bots")).toHaveAttribute("aria-checked", "true");
  await expect(option("Yomni Bots")).toHaveAccessibleDescription("Chat and work with your bots");
  await capture("mode-menu-bots-light");
  await option("Yomni Code").hover();
  await capture("mode-menu-hover-light", true);
  await page.keyboard.press("Escape");
  await selected("Yomni Bots");
  await capture("assistant-light-en");
  await choose("Yomni Code");
  await selected("Yomni Code");
  await capture("coding-light-en");
  result.checks.push(
    "English labels and light theme update both mode workspaces",
  );

  await appearance("zh-CN", "light", 790);
  await selected("Yomni Code");
  const bounds = await switcher().boundingBox();
  expect(bounds.width).toBeLessThan(180);
  expect(bounds.height).toBeLessThanOrEqual(34);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
  ).toBe(false);
  await capture("coding-light-zh-narrow");
  await switcher().press("Enter");
  await expect(option("Yomni Bots")).toBeVisible();
  const narrowMenuBounds = await menu().boundingBox();
  expect(narrowMenuBounds.x + narrowMenuBounds.width).toBeLessThan(790);
  await capture("mode-menu-narrow");
  await page.keyboard.press("Escape");
  await choose("Yomni Bots");
  await selected("Yomni Bots");
  await sharedShell();
  await capture("assistant-light-zh-narrow");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
  ).toBe(false);
  await page.getByRole("button", { name: "切换侧边栏", exact: true }).click();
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
  await page.locator(".activity-bar").getByRole("button", { name: "新对话", exact: true }).click();
  await sharedShell();
  await expect(page.locator(".yomni-assistant-list")).toBeVisible();
  await selected("Yomni Bots");
  result.checks.push(
    "Shared collapse/restore and new chat keep the assistant mode and sidebar contents",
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
  const titlebar = page.locator(".window-titlebar");
  await expect(titlebar.locator(".window-titlebar-drag-space")).toHaveCSS(
    "app-region",
    "drag",
  );
  await expect(titlebar.locator(".window-titlebar-controls")).toHaveCSS(
    "app-region",
    "drag",
  );
  await expect(
    titlebar.getByRole("button", { name: "文件", exact: true }),
  ).toHaveCSS("app-region", "no-drag");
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
      window?.setTitle("Yomni 模式切换预览");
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
