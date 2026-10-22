import { writePluginPackage } from "../../../../tools/test-plugin-package.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { parse } from "yaml";

const root = await mkdtemp(join(tmpdir(), "modera-skill-settings-"));
const data = join(root, "app");
const home = join(root, "home");
const artifacts = resolve(
  "artifacts/desktop",
  `configuration-scopes-${Date.now()}`,
);
await mkdir(artifacts, { recursive: true });
await mkdir(data, { recursive: true });
const shared = join(home, ".agents", "skills", "find-skills");
await mkdir(shared, { recursive: true });
await writeFile(
  join(shared, "SKILL.md"),
  await readFile(resolve("core/skills/find-skills/SKILL.md")),
);
const bootstrap = join(root, "bootstrap.mjs");
await writeFile(
  bootstrap,
  `import { app } from "electron";
app.setPath("userData", process.env.MODERA_TEST_DATA);
app.on("browser-window-created", (_event, window) => { window.show = () => {}; });
await import(${JSON.stringify(pathToFileURL(resolve("out/main/index.js")).href)});
`,
);
await writeFile(
  join(root, "package.json"),
  JSON.stringify({
    name: "modera-skill-tests",
    version: "0.1.0",
    main: "bootstrap.mjs",
  }),
);
const env = {
  ...process.env,
  MODERA_TEST_DATA: data,
  MODERA_DATA_DIR: "",
  USERPROFILE: home,
  HOME: home,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
let app;
let page;
try {
  app = await electron.launch({ args: [root], env });
  page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  await page.waitForFunction(() => Boolean(window.modera));
  const id = await page.evaluate(async () => {
    await window.modera.projects.select("independent");
    const result = await window.modera.conversations.create("independent");
    if (!result.ok) throw new Error(result.error.message);
    const updated = await window.modera.conversations.update(result.value.id, {
      title: "Skill discovery fixture",
    });
    if (!updated.ok) throw new Error(updated.error.message);
    return result.value.id;
  });
  const installed = join(
    data,
    "conversation-workspaces",
    id,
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
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: "插件", exact: true })
    .click();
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
    .locator(".extension-list .mu-manage-item")
    .filter({ hasText: "custom-interview" });
  await expect(row.getByRole("switch")).toHaveAttribute("aria-checked", "true");
  // A catalog refresh updates settings while the page stays mounted.
  const extra = join(
    data,
    "conversation-workspaces",
    id,
    ".agents",
    "skills",
    "another-fixture",
  );
  await mkdir(extra, { recursive: true });
  await writeFile(
    join(extra, "SKILL.md"),
    "---\nname: another-fixture\ndescription: New fixture\n---\nFollow the requested task.",
  );
  await page.evaluate(
    (id) => window.modera.plugins.list("independent", id),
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
    (id) => window.modera.plugins.list("independent", id),
    id,
  );
  await expect(row.getByRole("switch")).toHaveAttribute(
    "aria-checked",
    "false",
  );
  const workspaceConfig = join(
    data,
    "conversation-workspaces",
    id,
    ".modera",
    "config.yml",
  );
  assert.equal(
    parse(await readFile(workspaceConfig, "utf8")).profiles.default.skills[
      "custom-interview"
    ].enabled,
    false,
  );
  const second = await page.evaluate(async () => {
    const result = await window.modera.conversations.create("independent");
    if (!result.ok) throw new Error(result.error.message);
    return result.value.id;
  });
  const otherNames = await page.evaluate(
    (id) =>
      window.modera.plugins
        .list("independent", id)
        .then((value) => value.plugins.map((item) => item.manifest.name)),
    second,
  );
  assert(!otherNames.includes("custom-interview"));
  const scopePicker = page.locator(".extension-scope").getByRole("combobox");
  await scopePicker.click();
  await page.getByText("全局默认", { exact: true }).click();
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
    const imported = await window.modera.plugins.importDirectory();
    if (!imported.ok) throw new Error(imported.error.message);
    const ticket = await window.modera.plugins.prepareEnable(
      "test.configuration",
      null,
      true,
    );
    if (!ticket.ok) throw new Error(ticket.error.message);
    const enabled = await window.modera.plugins.setEnabled(
      "test.configuration",
      null,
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
  await expect(page.locator(".plugin-config")).toContainText(
    join("conversation-workspaces", id, ".modera", "config.yml"),
  );
  assert.equal(
    parse(await readFile(workspaceConfig, "utf8")).profiles.default.plugins[
      "test.configuration"
    ].config.count,
    7,
  );
  await scopePicker.click();
  await page.getByText("全局默认", { exact: true }).click();
  await expect(count).toHaveValue("1");
  await count.fill("3");
  await count.press("Tab");
  await expect(page.locator(".plugin-config")).toContainText("已保存");
  assert.equal(
    parse(await readFile(join(data, "config.yml"), "utf8")).profiles.default
      .plugins["test.configuration"].config.count,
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
  const toolSwitch = page.locator(".extension-tools").getByRole("switch");
  await toolSwitch.click();
  await expect(toolSwitch).toHaveAttribute("aria-checked", "false");
  assert.equal(
    parse(await readFile(workspaceConfig, "utf8")).profiles.default.tools
      .configuration_fixture_echo.enabled,
    false,
  );
  const otherTools = await page.evaluate(
    (id) =>
      window.modera.tools.settings({ projectId: "independent", sessionId: id }),
    second,
  );
  assert.equal(
    otherTools.tools.find(
      (tool) => tool.definition.id === "configuration_fixture_echo",
    ).enabled,
    true,
  );
  await page
    .locator(".extension-tools")
    .getByRole("button", { name: "继承全局" })
    .click();
  await expect(toolSwitch).toHaveAttribute("aria-checked", "true");
  await page.locator(".extension-scope").scrollIntoViewIfNeeded();
  await page.screenshot({
    path: join(artifacts, "conversation-settings.png"),
    animations: "disabled",
  });
  console.log(
    "PASS: scoped discovery, live settings refresh, global/conversation YAML edits, inherited parameters and isolated tool switches",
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
