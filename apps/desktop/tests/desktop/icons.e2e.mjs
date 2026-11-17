import assert from "node:assert/strict";
import { _electron as electron, expect } from "@playwright/test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { workbenchPage, nativeServiceCall } from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const desktop = fileURLToPath(new URL("../../", import.meta.url));
const artifacts = join(
  desktop,
  "artifacts/desktop",
  `lucide-icons-${Date.now()}`,
);
const profile = join(artifacts, "profile");
await mkdir(profile, { recursive: true });
const config = join(artifacts, "default.yml");
await writeFile(
  config,
  (await readFile(join(desktop, "config/default.yml"), "utf8")).replace(
    "yomni.user-accounts: { enabled: true }",
    "yomni.user-accounts: { enabled: false }",
  ),
);
const bootstrap = join(artifacts, "bootstrap.mjs");
await writeFile(
  bootstrap,
  `import {app} from 'electron'; app.setPath('userData',${JSON.stringify(profile)}); await import(${JSON.stringify(pathToFileURL(join(desktop, "out/main/index.js")).href)});`,
);
const plugins = await prepareBundledPlugins();
const env = {
  ...process.env,
  YOMNI_DATA_DIR: profile,
  YOMNI_DEFAULT_CONFIG: config,
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
for (const key of [
  "ELECTRON_RUN_AS_NODE",
  "YOMNI_CONFIG",
  "YOMNI_CONFIG",
  "YOMNI_DEV_BRIDGE_DIR",
])
  delete env[key];
const result = {
  artifacts,
  screenshots: [],
  measurements: [],
  pageErrors: [],
  warnings: [],
  checks: [],
};
let app, page;
async function capture(name) {
  await page.waitForTimeout(650);
  const sample = await page.locator("svg[data-icon]").evaluateAll((nodes) =>
    nodes
      .filter(
        (node) =>
          node.getBoundingClientRect().width > 0 &&
          node.getBoundingClientRect().height > 0,
      )
      .map((node) => ({
        name: node.dataset.icon,
        library: node.dataset.iconLibrary,
        viewBox: node.getAttribute("viewBox"),
        width: node.getBoundingClientRect().width,
        height: node.getBoundingClientRect().height,
        scaleX: Math.hypot(node.getScreenCTM().a, node.getScreenCTM().b),
        scaleY: Math.hypot(node.getScreenCTM().c, node.getScreenCTM().d),
        stroke: getComputedStyle(node).strokeWidth,
        fill: getComputedStyle(node).fill,
      })),
  );
  assert(sample.length > 5, `${name}: real interface icons must be visible`);
  for (const icon of sample) {
    assert.equal(
      icon.library,
      "lucide",
      `${name}: ${icon.name} still uses another library`,
    );
    assert.equal(icon.viewBox, "0 0 24 24", `${name}: ${icon.name} canvas`);
    assert.equal(parseFloat(icon.stroke), 1.5, `${name}: ${icon.name} stroke`);
    assert(
      Math.abs(icon.scaleX - icon.scaleY) < 0.01,
      `${name}: ${icon.name} distorted`,
    );
    if (!["square", "star"].includes(icon.name))
      assert.equal(
        icon.fill,
        "none",
        `${name}: ${icon.name} unexpectedly filled`,
      );
  }
  result.measurements.push({ name, icons: sample });
  const path = join(artifacts, name + ".png");
  await page.screenshot({ path, animations: "disabled" });
  result.screenshots.push(path);
}
async function settings() {
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("yomni.open-settings")),
  );
  await expect(page.locator(".settings-nav")).toBeVisible({ timeout: 30000 });
}
try {
  app = await electron.launch({ args: [bootstrap], env });
  page = await workbenchPage(app);
  page.setDefaultTimeout(15000);
  page.on("pageerror", (error) => result.pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "warning" || message.type() === "error")
      result.warnings.push(message.text());
  });
  await page
    .locator(".composer-project-trigger")
    .first()
    .waitFor({ state: "visible", timeout: 60000 });
  for (const theme of ["light", "dark"]) {
    await nativeServiceCall(page, "appearance", "setMode", { mode: theme });
    await page.evaluate((theme) => {
      localStorage.setItem("yomni.locale", "zh-CN");
      const appearance = JSON.parse(localStorage.getItem("yomni.theme") || "{}");
      localStorage.setItem(
        "yomni.theme",
        JSON.stringify({ ...appearance, mode: theme }),
      );
    }, theme);
    await resizeNativeWorkbench(app, page, 1180, 820);
    await page.reload();
    await page
      .locator(".composer-project-trigger")
      .first()
      .waitFor({ state: "visible", timeout: 45000 });
    await expect(page.locator(".desktop-appearance").first()).toHaveAttribute(
      "data-theme",
      theme,
    );
    await capture(`home-${theme}`);
    await page.locator(".composer-project-trigger").first().click();
    await page
      .locator(".composer-project-options")
      .getByRole("menuitem", { name: /添加项目/ })
      .click();
    const project = page.locator(".project-create-dialog");
    await capture(`project-cards-${theme}`);
    await project
      .getByRole("button", { name: "创建项目", exact: true })
      .click();
    await project
      .getByRole("button", { name: "选择项目图标和颜色", exact: true })
      .click();
    await capture(`project-icons-${theme}`);
    await page.keyboard.press("Tab");
    await page.waitForTimeout(650);
    await page.keyboard.press("Escape");
    await expect(page.locator(".yomni-appearance-picker")).toHaveCount(0);
    await expect(project).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(project).toHaveCount(0);
    await settings();
    await capture(`settings-${theme}`);
    await page
      .locator(".settings-nav")
      .getByRole("button", { name: "远程连接", exact: true })
      .click();
    await capture(`connections-${theme}`);
    await page
      .getByRole("navigation", { name: "工作台导航" })
      .getByRole("button", { name: "插件", exact: true })
      .click();
    await expect(page.locator(".settings-nav")).toHaveCount(0);
    const installed = page.getByRole("tab", { name: /已安装/ });
    if (await installed.isVisible()) await installed.click();
    await capture(`plugins-${theme}`);
    await resizeNativeWorkbench(app, page, 760, 700);
    await settings();
    await capture(`settings-${theme}-narrow`);
    await page
      .getByRole("button", { name: "新对话", exact: true })
      .first()
      .click();
    await expect(
      page.locator(".composer-project-trigger").first(),
    ).toBeVisible();
  }
  assert.deepEqual(result.pageErrors, []);
  result.checks.push(
    "Public Lucide markers, 24px canvas, uniform glyph scaling and outline fill verified across both themes, project cards/picker, settings, connections, plugin page and narrow windows",
  );
  result.passed = true;
} catch (error) {
  result.failure = error.stack || String(error);
  if (page) {
    result.visibleText = await page
      .locator("body")
      .innerText()
      .catch(() => "");
    await page
      .screenshot({ path: join(artifacts, "failure.png") })
      .catch(() => {});
  }
  throw error;
} finally {
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  console.log(
    JSON.stringify(
      {
        artifacts,
        passed: result.passed,
        failure: result.failure,
        screenshots: result.screenshots.length,
      },
      null,
      2,
    ),
  );
  if (app) {
    const child = app.process();
    let timer;
    try {
      await Promise.race([
        app.evaluate(({ app }) => app.exit(0)).catch(() => {}),
        new Promise((done) => {
          timer = setTimeout(done, 3000);
        }),
      ]);
      if (child.exitCode === null) {
        if (process.platform === "win32")
          await promisify(execFile)(
            "taskkill",
            ["/PID", String(child.pid), "/T", "/F"],
            { windowsHide: true },
          );
        else child.kill("SIGKILL");
      }
    } finally {
      clearTimeout(timer);
    }
  }
}
