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
const mode = (name) =>
  page
    .locator(".workspace-mode-switch:visible")
    .getByRole("tab", { name, exact: true });
const bar = () => page.locator(".composer-project-bar:visible");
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
  await expect(executor()).toHaveText("Yomni");
  await expect
    .poll(async () => {
      const header = await bar().boundingBox();
      const input = await page.locator(".composer-stack:visible").boundingBox();
      return Math.abs(input.y - header.y - header.height);
    })
    .toBeLessThanOrEqual(1);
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
  await expect(mode("编程")).toHaveAttribute("aria-selected", "true");
  await resizeNativeWorkbench(app, page, 1180, 820);
  await expectHome("new draft");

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
  await executor().click();
  await expect(page.getByRole("menu").last()).toBeVisible();
  await capture("executor-menu");
  await page.keyboard.press("Escape");

  await executor().click();
  await page.getByRole("menuitem", { name: "代码审查员", exact: true }).click();
  await expect(executor()).toHaveText("代码审查员");

  await mode("助理").click();
  await expect(mode("助理")).toHaveAttribute("aria-selected", "true");
  await expect(bar()).toHaveCount(0);
  await mode("编程").click();
  await expect(executor()).toHaveText("代码审查员");
  await executor().click();
  await page.getByRole("menuitem", { name: "Yomni", exact: true }).click();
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
