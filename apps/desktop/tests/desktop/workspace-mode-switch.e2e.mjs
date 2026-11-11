import { _electron as electron, expect } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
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

const desktop = fileURLToPath(new URL("../../", import.meta.url));
const artifacts = join(
  desktop,
  "artifacts/desktop",
  `workspace-modes-${Date.now()}`,
);
const profile = join(artifacts, "profile");
await mkdir(profile, { recursive: true });
const plugins = await prepareBundledPlugins();
const bootstrap = join(artifacts, "bootstrap.mjs");
await writeFile(
  bootstrap,
  `import {app} from 'electron';\napp.setPath('userData',${JSON.stringify(profile)});\nawait import(${JSON.stringify(pathToFileURL(join(desktop, "out/main/index.js")).href)});\n`,
);
const env = {
  ...process.env,
  YOMNI_DATA_DIR: profile,
  YOMNI_DEFAULT_CONFIG: join(desktop, "config/default.yml"),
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
      localStorage.setItem("pal.locale", locale);
      const theme = JSON.parse(localStorage.getItem("pal.theme") || "{}");
      localStorage.setItem("pal.theme", JSON.stringify({ ...theme, mode }));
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
try {
  app = await electron.launch({
    args: [bootstrap],
    env,
    cwd: desktop,
    timeout: 60000,
  });
  page = await workbenchPage(app);
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => result.pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") result.consoleErrors.push(message.text());
  });
  await prepareAccount(page);
  await expect(switcher()).toBeVisible({ timeout: 60000 });
  await appearance("zh-CN", "dark");
  await selected("编程");
  await expect(page.locator(".project-picker").first()).toBeVisible();
  await expect(switcher().getByRole("tab")).toHaveCount(2);
  await capture("coding-dark-zh");

  const general = switcher().getByRole("tab", { name: "通用", exact: true });
  await expect(general).toHaveText("");
  await expect(async () => {
    await page.mouse.move(600, 20);
    await general.locator(".workspace-mode-option").first().hover();
    await expect(
      page.getByRole("tooltip", { name: "通用", exact: true }),
    ).toBeVisible({ timeout: 1200 });
  }).toPass({ timeout: 10000, intervals: [500] });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await general.click();
  await selected("通用");
  await expect(page.locator(".assistant-plugin-layout")).toBeVisible();
  await capture("general-dark-zh");
  await page.reload();
  await selected("通用");
  await expect(page.locator(".assistant-plugin-layout")).toBeVisible();
  result.checks.push(
    "Pointer switching, icon tooltip/Escape, and existing mode identity persisted through reload",
  );

  await switcher().getByRole("tab", { name: "通用", exact: true }).focus();
  await page.keyboard.press("ArrowLeft");
  await selected("编程");
  await expect(page.locator(".project-picker").first()).toBeVisible();
  await switcher().getByRole("tab", { name: "通用", exact: true }).focus();
  await page.keyboard.press("Enter");
  await selected("通用");
  result.checks.push(
    "Arrow keys and Enter switch the actual project and assistant workspaces",
  );

  await appearance("en", "light");
  await selected("General");
  await capture("general-light-en");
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
  await switcher().getByRole("tab", { name: "通用", exact: true }).click();
  await selected("通用");
  await capture("general-light-zh-narrow");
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
          window.webContents.getURL().startsWith("pal-application:") &&
          window.webContents.getURL().includes("index.html"),
      );
      window?.setTitle("Yomni 模式切换预览");
      window?.show();
      window?.focus();
    });
    await capture("preview-general-dark-zh");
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
  if (page) await capture("failure").catch(() => {});
  process.exitCode = 1;
} finally {
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  console.log(JSON.stringify(result, null, 2));
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {});
}
