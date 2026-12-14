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
  openFirstBot,
  workbenchPage,
} from "./native-services.mjs";

const desktop = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const artifacts = join(
  desktop,
  "artifacts/desktop",
  `empty-home-${Date.now()}`,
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
  "YOMNI_CONFIG",
  "YOMNI_DATA_DIR",
])
  delete env[key];
const result = { artifacts, passed: false, checks: [], pageErrors: [] };
let app, page;
const call = (alias, method, input = {}) =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    alias,
    method,
    input,
  );
const bar = () => page.locator(".conversation-tab-topbar:visible").filter({has: page.locator(".composer-project-trigger")});
const executor = () =>
  bar().getByRole("button", {
    name: /选择智能体或团队|Choose an assistant or team/,
  });
async function capture(name) {
  await page.waitForTimeout(500);
  await page.screenshot({
    path: join(artifacts, `${name}.png`),
    animations: "disabled",
  });
}
async function expectHome(name) {
  await expect(bar()).toBeVisible();
  await expect(bar().locator(".composer-project-picker")).toBeVisible();
  await expect(executor()).toHaveCount(0);
  await expect
    .poll(async () => {
      const header = await bar().boundingBox();
      const input = await page.locator(".composer-stack:visible").boundingBox();
      return input.y - header.y - header.height;
    })
    .toBeGreaterThan(0);
  await expect(page.locator(".composer-project-bar-context:visible")).toHaveCount(0);
  await expect(bar().locator(".composer-environment-trigger")).toBeVisible();
  await expect(
    page.locator(".yomni-welcome-context").getByRole("button", {
      name: /选择智能体或团队|Choose an assistant or team/,
    }),
  ).toHaveCount(0);
  result.checks.push(name);
}
async function open(id) {
  await page.evaluate(
    (sessionId) =>
      window.dispatchEvent(
        new CustomEvent("yomni.workbench.open-conversation", {
          detail: { sessionId },
        }),
      ),
    id,
  );
}
try {
  app = await electron.launch({
    args: [join(desktop, "tests/desktop/bootstrap.mjs")],
    cwd: desktop,
    env,
  });
  page = await workbenchPage(app);
  page.setDefaultTimeout(15000);
  page.on("pageerror", (error) => result.pageErrors.push(error.message));
  await prepareAccount(page, auth.credentials);
  await page.evaluate(() => localStorage.setItem("yomni.locale", "zh-CN"));
  await page.reload();
  await expect(page.locator(".project-picker").first()).toBeVisible();
  await resizeNativeWorkbench(app, page, 1180, 820);
  await expectHome("new draft");
  const shortcuts = page.locator(".composer .yomni-workspace-shortcuts");
  if (process.platform === "win32") {
    const bounds = await bar().evaluate((el) => {
      const overlay = navigator.windowControlsOverlay.getTitlebarAreaRect();
      const rect = el.getBoundingClientRect();
      return {
        top: rect.top,
        right: rect.right,
        width: innerWidth,
        usableRight: overlay.right,
        end: rect.right - parseFloat(getComputedStyle(el).paddingRight),
      };
    });
    expect(bounds.top).toBe(0);
    expect(bounds.right).toBe(bounds.width);
    expect(bounds.end).toBeLessThanOrEqual(bounds.usableRight);
  }
  const wave = page.locator(".yomni-workspace-identity .yomni-tide path").first();
  await page.emulateMedia({reducedMotion:"no-preference"});
  const initial = await wave.getAttribute("d");
  await expect.poll(()=>wave.getAttribute("d")).not.toBe(initial);
  await page.emulateMedia({reducedMotion:"reduce"});
  await page.waitForTimeout(250);
  const stationary = await wave.getAttribute("d");
  await page.waitForTimeout(250);
  expect(await wave.getAttribute("d")).toBe(stationary);
  await page.emulateMedia({reducedMotion:"no-preference"});
  await shortcuts.locator(".yomni-menu-trigger").click();
  await page.getByRole("menuitem",{name:"自定义输入框"}).click();
  const editor = page.locator(".yomni-shortcut-editor");
  await editor.getByRole("button",{name:"固定 Notion",exact:true}).click();
  await expect(editor.getByRole("button",{name:"取消固定 Notion"})).toBeVisible();
  await editor.getByRole("button",{name:"恢复默认"}).click();
  await expect(editor.getByRole("button",{name:"固定 Notion",exact:true})).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(editor).toBeHidden();
  await shortcuts.getByRole("button",{name:"GitHub"}).press("Enter");
  await expect(page.locator(".composer-connector-dialog")).toContainText("设置连接");
  await page.keyboard.press("Escape");
  await page.locator(".composer-invite").click();
  await expect(page.locator(".composer-mentions[data-invitation]")).toContainText("选择项目");
  await page.keyboard.press("Escape");
  await expect(page.locator(".composer-mentions[data-invitation]")).toBeHidden();
  const commands = page.locator(".window-titlebar .yomni-menu-trigger");
  await commands.click();
  await expect(page.getByRole("menuitem", {name:"文件",exact:true})).toBeVisible();
  await page.keyboard.press("Escape");
  result.checks.push("Composer tools, Bot invitation and application menu open and dismiss");


  // A real allocated, unsent conversation must keep the same home controls.
  const empty = await call("workflowWrite", "create", {
    args: [],
  });
  await call("workflowWrite", "update", {
    args: [empty.id, { title: "Empty conversation fixture" }],
  });
  await open(empty.id);
  await expectHome("allocated empty conversation");
  await capture("empty-light");
  await openFirstBot(page);
  await expect(page.locator(".assistant-plugin-content")).toBeVisible();
  await expect(bar()).toHaveCount(0);
  await open(empty.id);
  await expectHome("assistant to coding restores empty conversation");
  await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
  await expect(page.locator(".desktop-appearance").first()).toHaveAttribute(
    "data-theme",
    "dark",
  );
  await resizeNativeWorkbench(app, page, 800, 720);
  await expectHome("dark narrow empty conversation");
  await capture("empty-dark-narrow");
  await bar().locator(".composer-project-trigger").click();
  await expect(page.locator(".composer-project-options")).toBeVisible();
  await capture("project-menu-dark-narrow");
  await page.keyboard.press("Escape");
  await expect(page.locator(".composer-project-options")).toHaveCount(0);

  await call("workflowWrite", "appendUiMessage", {
    args: [
      empty.id,
      undefined,
      {
        id: crypto.randomUUID(),
        role: "assistant",
        content: "Existing conversation fixture",
        createdAt: new Date().toISOString(),
      },
    ],
  });
  await open(empty.id);
  await expect(page.locator(".message-row")).toContainText(
    "Existing conversation fixture",
  );
  await expect(bar()).toHaveCount(0);
  result.checks.push("nonempty conversation keeps ordinary composer");
  assert.deepEqual(result.pageErrors, []);
  result.passed = true;
} catch (error) {
  result.error = error.stack;
  process.exitCode = 1;
  if (page && !page.isClosed()) await capture("failure").catch(() => {});
} finally {
  if (app)
    await app
      .evaluate(({ app }) => app.exit(0))
      .catch(() => app.process().kill());
  await auth.close();
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  console.log(JSON.stringify(result, null, 2));
}
// The isolated app is force-exited above; close retained Playwright transports too.
process.exit(process.exitCode ?? 0);
