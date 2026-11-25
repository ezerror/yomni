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
  nativeServiceCall,
  prepareAccount,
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
const switcher = () =>
  page.locator(".workspace-mode-switch").filter({ visible: true }).first();
const capture = async (name) => {
  await page.mouse.move(600, 20);
  await page.waitForTimeout(500);
  const path = join(artifacts, `${name}.png`);
  await page.screenshot({ path, animations: "disabled" });
  result.screenshots.push(path);
};
const selected = (name) =>
  expect(switcher().getByRole("tab", { name, exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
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
  await expect(
    sidebar.getByRole("img", { name: "Yomni", exact: true }),
  ).toBeVisible();
  await expect(
    sidebar.getByRole("button", { name: "搜索对话", exact: true }),
  ).toBeVisible();
  await expect(
    sidebar.getByRole("button", { name: "新对话", exact: true }),
  ).toBeVisible();
  await expect(
    sidebar.getByRole("button", { name: "插件", exact: true }),
  ).toBeVisible();
  await expect(
    sidebar.getByRole("button", { name: "连接器", exact: true }),
  ).toBeVisible();
  await expect(
    sidebar.locator(".account-menu button[aria-haspopup]").first(),
  ).toBeVisible();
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
  await selected("编程");
  await expect(page.locator(".project-picker").first()).toBeVisible();
  await expect(switcher().getByRole("tab")).toHaveCount(2);
  await sharedShell();
  await capture("coding-dark-zh");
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

  const general = switcher().getByRole("tab", { name: "伙伴", exact: true });
  await expect(general).toHaveText("");
  await expect(async () => {
    await page.mouse.move(600, 20);
    await general.locator(".workspace-mode-option").first().hover();
    await expect(
      page.getByRole("tooltip", { name: "伙伴", exact: true }),
    ).toBeVisible({ timeout: 1200 });
  }).toPass({ timeout: 10000, intervals: [500] });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await general.click();
  await selected("伙伴");
  await expect(page.locator(".assistant-plugin-content")).toBeVisible();
  await expect(
    page.locator(".app-sidebar-work-scroll .yomni-assistant-list"),
  ).toBeVisible();
  await expect(page.locator(".project-picker:visible")).toHaveCount(0);
  const sidebar = await sharedShell();
  await capture("assistant-dark-zh");
  await sidebar.getByRole("button", { name: "插件", exact: true }).click();
  await expect(page.locator(".plugins-workbench")).toBeVisible();
  await sharedShell();
  await capture("assistant-plugins-navigation");
  await sidebar.getByRole("button", { name: "新对话", exact: true }).click();
  await expect(page.locator(".plugins-workbench:visible")).toHaveCount(0);
  await expect(page.locator(".assistant-plugin-native")).toBeVisible();
  await sidebar.getByRole("button", { name: /^伙伴操作:/ }).click();
  await page.getByRole("menuitem", { name: "个人档案", exact: true }).click();
  await expect(page.locator(".yomni-assistant-profile")).toBeVisible();
  await sharedShell();
  await capture("assistant-profile");
  await sidebar.getByRole("button", { name: "新对话", exact: true }).click();
  await expect(page.locator(".yomni-assistant-profile:visible")).toHaveCount(0);
  await expect(page.locator(".assistant-plugin-native")).toBeVisible();
  await sidebar.locator(".account-menu button[aria-haspopup]").first().click();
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
    await switcher().getByRole("tab", { name: "编程", exact: true }).click();
    await expect(page.locator(".project-picker").first()).toBeVisible();
    await switcher().getByRole("tab", { name: "伙伴", exact: true }).click();
    await expect(page.locator(".yomni-assistant-list")).toBeVisible();
  }
  for (let round = 0; round < 4; round++) {
    await switcher().getByRole("tab", { name: "编程", exact: true }).click();
    await switcher().getByRole("tab", { name: "伙伴", exact: true }).click();
  }
  await expect(switcher().locator(".yomni-tabs-scroll-button")).toHaveCount(0);
  result.checks.push(
    "Repeated mode switches do not create scroll arrows over tabs that fit",
  );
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
  await selected("伙伴");
  await expect(page.locator(".assistant-plugin-content")).toBeVisible();
  await sharedShell();
  result.checks.push(
    "Pointer switching, icon tooltip/Escape, and existing mode identity persisted through reload",
  );

  await switcher().getByRole("tab", { name: "伙伴", exact: true }).focus();
  await page.keyboard.press("ArrowLeft");
  await selected("编程");
  await expect(page.locator(".project-picker").first()).toBeVisible();
  await switcher().getByRole("tab", { name: "伙伴", exact: true }).focus();
  await page.keyboard.press("Enter");
  await selected("伙伴");
  result.checks.push(
    "Arrow keys and Enter switch the actual project and assistant workspaces",
  );

  await appearance("en", "light");
  await selected("Companion");
  await capture("assistant-light-en");
  await switcher().getByRole("tab", { name: "Coding", exact: true }).click();
  await selected("Coding");
  await capture("coding-light-en");
  result.checks.push(
    "English labels and light theme update both mode workspaces",
  );

  await appearance("zh-CN", "light", 760);
  await selected("编程");
  const bounds = await switcher().boundingBox();
  expect(bounds.width).toBeLessThan(180);
  expect(bounds.height).toBeLessThanOrEqual(34);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
  ).toBe(false);
  await capture("coding-light-zh-narrow");
  await switcher().getByRole("tab", { name: "伙伴", exact: true }).click();
  await selected("伙伴");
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
  await page.getByRole("button", { name: "新对话", exact: true }).click();
  await sharedShell();
  await expect(page.locator(".yomni-assistant-list")).toBeVisible();
  await selected("伙伴");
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
