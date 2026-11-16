import { writePluginPackage } from "../../../../tools/test-plugin-package.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { parse } from "yaml";
import { accountPage, setupAdministrator } from "./account-pages.mjs";

const root = await mkdtemp(join(tmpdir(), "yomni-skill-settings-"));
const data = join(root, "app");
const home = join(root, "home");
const plugins = join(root, "empty-plugins");
const artifacts = resolve(
  "artifacts/desktop",
  `configuration-scopes-${Date.now()}`,
);
await mkdir(artifacts, { recursive: true });
await mkdir(data, { recursive: true });
await mkdir(plugins);
const shared = join(home, ".agents", "skills", "find-skills");
await mkdir(shared, { recursive: true });
await writeFile(
  join(shared, "SKILL.md"),
  "---\nname: find-skills\ndescription: Shared skill fixture\n---\nFind a skill for the requested task.",
);
const bootstrap = join(root, "bootstrap.mjs");
await writeFile(
  bootstrap,
  `import { app } from "electron";
app.setPath("userData", process.env.YOMNI_TEST_DATA);
await import(${JSON.stringify(pathToFileURL(resolve("out/main/index.js")).href)});
`,
);
await writeFile(
  join(root, "package.json"),
  JSON.stringify({
    name: "yomni-skill-tests",
    version: "0.1.0",
    main: "bootstrap.mjs",
  }),
);
const env = {
  ...process.env,
  YOMNI_TEST_DATA: data,
  YOMNI_DATA_DIR: "",
  YOMNI_PLUGINS_DIR: plugins,
  USERPROFILE: home,
  HOME: home,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
let app;
let page;
try {
  app = await electron.launch({ args: [root], env });
  page = await setupAdministrator(app, await accountPage(app), {
    username: "configuration-test",
    password: "Configuration-fixture-2026",
  });
  page.setDefaultTimeout(15000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.waitForFunction(() => Boolean(window.yomni));
  const id = await page.evaluate(async () => {
    await window.yomni.projects.select("independent");
    const result = await window.yomni.conversations.create("independent");
    if (!result.ok) throw new Error(result.error.message);
    const updated = await window.yomni.conversations.update(result.value.id, {
      title: "Skill discovery fixture",
    });
    if (!updated.ok) throw new Error(updated.error.message);
    return result.value.id;
  });
  const workspace = await page.evaluate(
    (id) => window.yomni.conversations.workspace("independent", id),
    id,
  );
  assert(workspace.ok && workspace.value.path, JSON.stringify(workspace));
  const workspacePath = workspace.value.path;
  const installed = join(
    workspacePath,
    ".agents",
    "skills",
    "custom-interview",
  );
  await mkdir(installed, { recursive: true });
  await writeFile(
    join(installed, "SKILL.md"),
    "---\nname: custom-interview\ndescription: Interview fixture\n---\nAsk about the requested plan.",
  );
  await page.reload();
  await page
    .getByText("Skill discovery fixture", { exact: true })
    .first()
    .click();
  await page.locator('[data-workbench-id="plugins"]').click();
  await page.getByRole("tab", { name: /^技能/ }).click();
  await expect(
    page.locator(".extension-list").getByText("find-skills", { exact: true }),
  ).toHaveCount(1);
  await expect(
    page
      .locator(".extension-list")
      .getByText("custom-interview", { exact: true }),
  ).toHaveCount(1);
  const row = page
    .locator(".extension-list article")
    .filter({ hasText: "custom-interview" });
  await expect(row.getByRole("switch")).toHaveAttribute("aria-checked", "true");
  // A catalog refresh updates settings while the page stays mounted.
  const extra = join(workspacePath, ".agents", "skills", "another-fixture");
  await mkdir(extra, { recursive: true });
  await writeFile(
    join(extra, "SKILL.md"),
    "---\nname: another-fixture\ndescription: New fixture\n---\nFollow the requested task.",
  );
  await page.evaluate(
    (id) => window.yomni.plugins.list("independent", id, { refresh: true }),
    id,
  );
  await expect(
    page
      .locator(".extension-list")
      .getByText("another-fixture", { exact: true }),
  ).toHaveCount(1);
  await row.getByRole("switch").click();
  await expect(row.getByRole("switch")).toHaveAttribute(
    "aria-checked",
    "false",
  );
  await page.evaluate(
    (id) => window.yomni.plugins.list("independent", id, { refresh: true }),
    id,
  );
  await expect(row.getByRole("switch")).toHaveAttribute(
    "aria-checked",
    "false",
  );
  const workspaceConfig = join(
    data,
    "data",
    "settings",
    "configuration",
    "sessions",
    `scope-${id}`,
    "config.yml",
  );
  assert.equal(
    parse(await readFile(workspaceConfig, "utf8")).profiles.default.skills[
      "custom-interview"
    ].enabled,
    false,
  );
  const second = await page.evaluate(async () => {
    const result = await window.yomni.conversations.create("independent");
    if (!result.ok) throw new Error(result.error.message);
    return result.value.id;
  });
  const otherNames = await page.evaluate(
    (id) =>
      window.yomni.plugins
        .list("independent", id)
        .then((value) => value.plugins.map((item) => item.manifest.name)),
    second,
  );
  assert(!otherNames.includes("custom-interview"));
  const scopePicker = page.locator(".extension-scope").getByRole("combobox");
  await scopePicker.click();
  await page.getByRole("option", { name: "所有工作区", exact: true }).click();
  await expect(
    page
      .locator(".extension-list")
      .getByText("custom-interview", { exact: true }),
  ).toHaveCount(0);
  await scopePicker.click();
  await page.getByText("当前会话", { exact: true }).click();
  await expect(row.getByRole("switch")).toHaveAttribute(
    "aria-checked",
    "false",
  );

  // Import a data-free fixture to exercise the actual config editor and tool switches.
  const fixture = join(root, "settings-fixture");
  await mkdir(fixture);
  const definition = {
    id: "configuration_fixture_echo",
    title: "Echo fixture",
    description: "Configuration regression",
    inputSchema: { type: "object", properties: {} },
    requiredPermissions: [],
  };
  await writePluginPackage(join(fixture), {
    apiVersion: 1,
    id: "test.configuration",
    name: "Configuration fixture",
    version: "0.1.0",
    main: "index.cjs",
    permissions: [],
    tools: [definition],
    config: { count: { type: "number", title: "Count", default: 1 } },
  });
  await writeFile(
    join(fixture, "index.cjs"),
    `module.exports.activate = async host => ({ tools: [{ definition: ${JSON.stringify(definition)}, execute: async (_input, context) => (await host.config.read(context.projectId)).values }] });`,
  );
  await app.evaluate(({ dialog }, directory) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [directory],
    });
  }, fixture);
  await page.evaluate(async () => {
    const imported = await window.yomni.plugins.importDirectory();
    if (!imported.ok) throw new Error(imported.error.message);
    const ticket = await window.yomni.plugins.prepareEnable(
      "test.configuration",
      true,
    );
    if (!ticket.ok) throw new Error(ticket.error.message);
    const enabled = await window.yomni.plugins.setEnabled(
      "test.configuration",
      true,
      ticket.value.token,
    );
    if (!enabled.ok) throw new Error(enabled.error.message);
  });
  await page.getByRole("tab", { name: /^插件包/ }).click();
  await page
    .locator(".extension-list")
    .getByText("Configuration fixture", { exact: true })
    .click();
  const count = page.locator(".plugin-config").getByRole("spinbutton");
  await expect(count).toHaveValue("1");
  await count.fill("7");
  await count.press("Tab");
  await expect(page.locator(".plugin-config")).toContainText("已保存");
  await expect(page.locator(".plugin-config")).toContainText(workspaceConfig);
  assert.equal(
    parse(await readFile(workspaceConfig, "utf8")).profiles.default.plugins[
      "test.configuration"
    ].config.count,
    7,
  );
  await scopePicker.click();
  await page.getByRole("option", { name: "所有工作区", exact: true }).click();
  await expect(count).toHaveValue("1");
  await count.fill("3");
  await count.press("Tab");
  await expect(page.locator(".plugin-config")).toContainText("已保存");
  assert.equal(
    parse(await readFile(join(data, "data", "settings", "config.yml"), "utf8"))
      .profiles.default.plugins["test.configuration"].config.count,
    3,
  );
  await scopePicker.click();
  await page.getByText("当前会话", { exact: true }).click();
  await expect(count).toHaveValue("7");
  await page
    .locator(".plugin-config-field")
    .getByRole("button", { name: "恢复继承" })
    .click();
  await expect(count).toHaveValue("3");
  await expect(page.locator(".extension-detail .extension-tools")).toHaveCount(
    0,
  );
  await expect(
    page.locator(".extension-detail").getByRole("switch"),
  ).toHaveCount(1);
  const capture = async (name) => {
    for (const mode of ["light", "dark"]) {
      await page.evaluate((mode) => {
        localStorage.setItem(
          "yomni.theme",
          JSON.stringify({ mode, lightThemeId: "yomni", darkThemeId: "yomni" }),
        );
        window.dispatchEvent(new Event("yomni.theme-change"));
      }, mode);
      await expect(page.locator(".desktop-appearance").first()).toHaveAttribute(
        "data-theme",
        mode,
      );
      await page.screenshot({
        path: join(artifacts, `${name}-${mode}.png`),
        animations: "disabled",
      });
    }
  };
  await capture("plugin-detail");
  await page.setViewportSize({ width: 720, height: 900 });
  await capture("plugin-detail-narrow");
  await page.setViewportSize({ width: 1160, height: 900 });
  await page.locator('[data-workbench-id="connectors"]').click();
  await expect(page.locator(".connector-scope")).toContainText("当前对话");
  await page
    .locator(".connector-settings article")
    .getByRole("button", { name: "Configuration fixture", exact: true })
    .click();
  const toolSwitch = page
    .locator(".connector-tools-panel .extension-tools")
    .getByRole("switch");
  await expect(toolSwitch).toHaveAttribute("aria-checked", "true");
  await toolSwitch.focus();
  await page.keyboard.press("Enter");
  await expect(toolSwitch).toHaveAttribute("aria-checked", "false");
  assert.equal(
    parse(await readFile(workspaceConfig, "utf8")).profiles.default.tools
      .configuration_fixture_echo.enabled,
    false,
  );
  const otherTools = await page.evaluate(
    (id) =>
      window.yomni.tools.settings({ projectId: "independent", sessionId: id }),
    second,
  );
  assert.equal(
    otherTools.tools.find(
      (tool) => tool.definition.id === "configuration_fixture_echo",
    ).enabled,
    true,
  );
  await page
    .locator(".connector-tools-panel .extension-tools")
    .getByRole("button", { name: "继承全局" })
    .focus();
  await capture("connector-tool-disabled");
  await page.keyboard.press("Enter");
  await expect(toolSwitch).toHaveAttribute("aria-checked", "true");
  await capture("connector-detail");
  await page.setViewportSize({ width: 720, height: 900 });
  await capture("connector-detail-narrow");
  await page.locator(".connector-scope").getByRole("combobox").click();
  await expect(page.getByRole("listbox")).toBeVisible();
  await capture("connector-scope-menu-narrow");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  console.log(
    "PASS: scoped discovery, live settings refresh, global/conversation YAML edits, inherited parameters, connector-only tool switches, keyboard inheritance, light/dark and narrow layouts",
    artifacts,
  );
} catch (cause) {
  if (page) {
    await page
      .screenshot({ path: join(artifacts, "failure.png") })
      .catch(() => {});
    console.log(await page.locator("body").innerText());
  }
  throw cause;
} finally {
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
