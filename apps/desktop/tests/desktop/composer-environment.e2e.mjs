import { _electron as electron, expect } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import {
  nativeContributionCall,
  nativeServiceCall,
  workbenchPage,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const desktop = resolve(import.meta.dirname, "../..");
const artifacts = join(
  desktop,
  "artifacts/desktop",
  `composer-environment-${Date.now()}`,
);
const profile = join(artifacts, "profile");
const projectPath = join(artifacts, "project");
await mkdir(profile, { recursive: true });
await mkdir(projectPath);
const config = parse(
  await readFile(join(desktop, "config/default.yml"), "utf8"),
);
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
const configFile = join(artifacts, "fixture.yml");
await writeFile(configFile, stringify(config));
const plugins = await prepareBundledPlugins();
const env = {
  ...process.env,
  YOMNI_DATA_DIR: profile,
  YOMNI_TEST_DATA: profile,
  YOMNI_DEFAULT_CONFIG: configFile,
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
for (const key of [
  "ELECTRON_RUN_AS_NODE",
  "YOMNI_CONFIG",
  "YOMNI_DEV_BRIDGE_DIR",
])
  delete env[key];

const app = await electron.launch({
  args: [join(desktop, "tests/desktop/bootstrap.mjs")],
  cwd: desktop,
  env,
});
try {
  const page = await workbenchPage(app);
  const call = (alias, method, input) =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      alias,
      method,
      input,
    );
  const capture = async (name) => {
    await page.mouse.move(520, 80);
    await page.waitForTimeout(350);
    await page.screenshot({
      path: join(artifacts, `${name}.png`),
      animations: "disabled",
      caret: "hide",
    });
  };
  const open = (sessionId) =>
    page.evaluate((id) => {
      window.dispatchEvent(
        new CustomEvent("yomni.workbench.open-conversation", {
          detail: { sessionId: id },
        }),
      );
    }, sessionId);
  const bar = page.locator(".composer-project-bar:visible");
  const chooser = bar
    .locator(".composer-environment-control")
    .getByRole("button", {
      name: "选择知识库",
      exact: true,
    });
  const edit = async () => {
    await page
      .getByRole("button", { name: "添加与输入选项", exact: true })
      .click();
    await page.getByText("编辑输入区", { exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "编辑输入区" });
    await dialog.getByRole("tab", { name: "环境", exact: true }).click();
    return dialog;
  };

  await expect(bar.locator(".composer-environment-trigger")).toBeVisible({
    timeout: 45000,
  });
  await page.evaluate(() => localStorage.setItem("yomni.locale", "zh-CN"));
  await page.reload();
  await expect(bar.locator(".composer-environment-trigger")).toBeVisible({
    timeout: 45000,
  });
  await bar.locator(".composer-environment-trigger").click();
  await expect(
    page.locator('[data-plugin-environment="yomni.worktrees.environment"]'),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  await call("projectOperations", "importDirectory", {
    path: projectPath,
    displayName: "Knowledge environment fixture",
  });
  const projectId = (await call("projects", "snapshot")).snapshot.activeId;
  const session = await call("workflowWrite", "create", { args: [projectId] });
  await call("workflowWrite", "appendUiMessage", {
    args: [
      session.id,
      projectId,
      {
        id: crypto.randomUUID(),
        role: "assistant",
        content: "Knowledge conversation fixture",
        createdAt: new Date().toISOString(),
      },
    ],
  });
  await open(session.id);
  await expect(page.locator(".message-row")).toContainText(
    "Knowledge conversation fixture",
  );
  await expect(chooser).toContainText("全部知识库");
  await expect(
    page.locator(".plugin-before-composer .knowledge-conversation-selector"),
  ).toHaveCount(0);
  await resizeNativeWorkbench(app, page, 760, 720);
  await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
  await expect(page.locator(".desktop-appearance").first()).toHaveAttribute(
    "data-theme",
    "dark",
  );
  await chooser.press("Enter");
  const projectLibraries = page.getByRole("menuitem", {
    name: "当前项目全部知识库",
    exact: true,
  });
  await expect(projectLibraries).toBeVisible();
  await capture("knowledge-menu-dark-narrow");
  await page.keyboard.press("Escape");
  await expect(projectLibraries).not.toBeVisible();
  await chooser.click();
  await projectLibraries.click();
  await expect(chooser).toContainText("当前项目全部知识库");

  let dialog = await edit();
  const pin = dialog.getByRole("button", { name: /固定/ });
  await pin.click();
  await expect(pin).toHaveAttribute("aria-pressed", "true");
  await dialog.getByRole("button", { name: /隐藏/ }).click();
  await capture("edit-environment-dark-narrow");
  await dialog.getByRole("button", { name: "完成", exact: true }).click();
  await expect(bar).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".yomni-workspace-sidebar")).toBeVisible();
  await open(session.id);
  await expect(page.locator(".message-row")).toContainText(
    "Knowledge conversation fixture",
  );
  await expect(bar).toHaveCount(0);
  dialog = await edit();
  await dialog
    .getByRole("button", { name: "恢复本组默认", exact: true })
    .click();
  await dialog.getByRole("button", { name: "完成", exact: true }).click();
  await expect(chooser).toContainText("当前项目全部知识库");
  await nativeServiceCall(page, "appearance", "setMode", { mode: "light" });
  await resizeNativeWorkbench(app, page, 1180, 820);
  await expect(page.locator(".desktop-appearance").first()).toHaveAttribute(
    "data-theme",
    "light",
  );
  await capture("knowledge-environment-light");
  console.log(`Composer environment acceptance passed. Evidence: ${artifacts}`);
} finally {
  await app.close();
}
