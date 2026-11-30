import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { _electron, expect } from "@playwright/test";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import {
  nativeContributionCall,
  nativeServiceCall,
  workbenchPage,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const evidence = join(
  root,
  "artifacts",
  "desktop",
  `agent-organization-${Date.now()}`,
);
const profile = join(evidence, "profile");
const bootstrap = join(evidence, "bootstrap.mjs");
const configuration = join(evidence, "default.yml");
const plugins =
  process.env.YOMNI_ORG_QA_PLUGIN_DIR ?? (await prepareBundledPlugins());
const team = "Delivery Operations";
const lead = "Delivery Lead";
const builder = "Builder";
const checker = "Checker";
const outsider = "External Reviewer";
const direct = "Team coordinator";
const report = { checks: [], screenshots: [], rendererErrors: [] };
const applicationLogs = [];
let app;
let page;
let guest;

await mkdir(profile, { recursive: true });
await writeFile(
  configuration,
  (await readFile(join(root, "config", "default.yml"), "utf8")).replace(
    "yomni.user-accounts: { enabled: true }",
    "yomni.user-accounts: { enabled: false }",
  ),
);
await writeFile(
  bootstrap,
  `import { app } from ${JSON.stringify("electron")};\napp.setPath('userData', ${JSON.stringify(profile)});\nawait import(${JSON.stringify(pathToFileURL(join(root, "out", "main", "index.js")).href)});\n`,
);

const env = {
  ...process.env,
  YOMNI_DATA_DIR: profile,
  YOMNI_DEFAULT_CONFIG: configuration,
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
for (const key of [
  "ELECTRON_RUN_AS_NODE",
  "YOMNI_DEV_BRIDGE_DIR",
  "YOMNI_CONFIG",
])
  delete env[key];

async function launch() {
  guest = undefined;
  app = await _electron.launch({
    args: [bootstrap],
    cwd: root,
    env,
    timeout: 60_000,
  });
  for (const stream of [app.process().stdout, app.process().stderr])
    stream?.on("data", (chunk) => applicationLogs.push(String(chunk)));
  page = await workbenchPage(app);
  page.setDefaultTimeout(18_000);
  page.on("pageerror", (error) => report.rendererErrors.push(error.message));
}

async function screenshot(name, target = guest) {
  const filename = join(evidence, `${name}.png`);
  await target.screenshot({ path: filename, animations: "disabled" });
  report.screenshots.push(filename);
}

async function openAgents(locale = "en") {
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 30_000,
  });
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("yomni.open-settings")),
  );
  const text = locale.startsWith("zh")
    ? { nav: "智能体", create: "新建智能体" }
    : { nav: "Agents", create: "New agent" };
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: text.nav, exact: true })
    .click();

  let candidate;
  await expect
    .poll(
      async () => {
        for (const current of app.context().pages().reverse()) {
          if (
            !current.url().startsWith("yomni-plugin-ui:") ||
            !current.url().includes("settings.html")
          )
            continue;
          if (
            await current
              .getByRole("button", { name: text.create, exact: true })
              .isVisible()
              .catch(() => false)
          ) {
            candidate = current;
            return true;
          }
        }
        return false;
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  if (guest !== candidate)
    candidate.on("pageerror", (error) =>
      report.rendererErrors.push(error.message),
    );
  guest = candidate;
}

function exactButton(name, target = guest) {
  return target.getByRole("button", { name, exact: true });
}

async function openTeam(locale = "en") {
  await exactButton(
    `${locale.startsWith("zh") ? "编辑" : "Edit "}${team}`,
  ).click();
}

async function returnToList() {
  await exactButton("Agents and teams").click();
  await expect(exactButton("New agent")).toBeVisible();
}

async function save() {
  await exactButton("Save changes").click();
  await expect(guest.getByRole("status")).toContainText(
    "Saved. Applies to new conversations.",
  );
  await expect(exactButton("Save changes")).toBeDisabled();
}

async function createAgent(name) {
  await exactButton("New agent").click();
  await guest.getByLabel("Name", { exact: true }).fill(name);
  await guest
    .getByRole("textbox", { name: "Instructions", exact: true })
    .fill(`Perform the work assigned to ${name}.`);
  await save();
  await returnToList();
}

async function addTeam() {
  await exactButton("New team").click();
  await guest.getByLabel("Name", { exact: true }).fill(team);
  const picker = guest.getByRole("combobox", {
    name: "Select members",
    exact: true,
  });
  for (const name of [lead, builder, checker]) {
    await picker.fill(name);
    await guest.getByRole("option", { name, exact: true }).click();
  }
  await picker.press("Escape");
}

const organization = (locale = "en") =>
  guest.getByRole("region", {
    name: locale.startsWith("zh") ? "组织架构" : "Organization",
    exact: true,
  });

function manager(member, locale = "en") {
  return organization(locale).getByRole("combobox", {
    name: locale.startsWith("zh")
      ? `汇报给：${member}`
      : `Reports to: ${member}`,
    exact: true,
  });
}

async function move(member, to) {
  const select = manager(member);
  await select.press("Enter");
  await guest.getByRole("option", { name: to, exact: true }).click();
  await expect(select).toContainText(to);
  await expect(select).toBeFocused();
}

async function node(member, locale = "en") {
  return manager(member, locale).evaluate((control) => {
    const line = control.closest("li[data-agent-org-member]");
    if (!line) throw new Error("Reporting control has no member node");
    return {
      id: line.dataset.agentOrgMember,
      parent:
        line.parentElement?.closest("li[data-agent-org-member]")?.dataset
          .agentOrgMember ?? null,
    };
  });
}

async function expectTree(checkerManager = builder, locale = "en") {
  const tree = organization(locale).getByRole("list", {
    name: locale.startsWith("zh") ? "汇报结构" : "Reporting structure",
    exact: true,
  });
  await expect(tree).toBeVisible();
  await expect(tree.locator("li[data-agent-org-member]")).toHaveCount(3);
  const leadNode = await node(lead, locale);
  const builderNode = await node(builder, locale);
  const checkerNode = await node(checker, locale);
  assert.equal(leadNode.parent, null);
  assert.equal(builderNode.parent, leadNode.id);
  assert.equal(
    checkerNode.parent,
    checkerManager === lead ? leadNode.id : builderNode.id,
  );
  return {
    lead: leadNode.id,
    builder: builderNode.id,
    checker: checkerNode.id,
  };
}

const nativeCall = (service, method, input) =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    service,
    method,
    input,
  );

async function importProject(name) {
  const path = join(evidence, name);
  await mkdir(path);
  await nativeCall("projectOperations", "importDirectory", {
    path,
    displayName: name,
  });
  const projects = await nativeCall("projects", "list", {});
  const project = projects.items.find((item) => item.name === name);
  assert(project, `Could not import ${name}`);
  return project.id;
}

async function projectAgents(projectId) {
  await nativeCall("projectOperations", "select", { id: projectId });
  await page.reload();
  await expect(page.locator(".shell")).toBeVisible();
  await openAgents();
  await openTeam();
  await expect(
    exactButton("Create project override").or(
      exactButton("Remove project override"),
    ),
  ).toBeVisible();
}

async function persisted() {
  return JSON.parse(
    await readFile(
      join(
        profile,
        "data",
        "plugins",
        "storage",
        "yomni.agents",
        "agents.json",
      ),
      "utf8",
    ),
  );
}

const findTeam = (profiles) => profiles?.find((item) => item.name === team);
const expectedEdges = (ids, checkerManager = "builder") => ({
  [ids.builder]: ids.lead,
  [ids.checker]: ids[checkerManager],
});
const edges = (record) =>
  Object.fromEntries(
    record?.reportsTo?.map(({ memberId, managerId }) => [
      memberId,
      managerId,
    ]) ?? [],
  );

try {
  console.log(evidence);
  await launch();
  await page.evaluate(() => localStorage.setItem("yomni.locale", "en"));
  await nativeServiceCall(page, "appearance", "setMode", { mode: "light" });
  await page.reload();
  await openAgents();
  for (const name of [lead, builder, checker, outsider])
    await createAgent(name);
  await addTeam();
  await expect(organization()).toBeVisible();
  for (const name of [lead, builder, checker])
    await expect(manager(name)).toContainText(direct);
  await move(builder, lead);
  await move(checker, builder);
  const ids = await expectTree();

  const leadSelect = manager(lead);
  await leadSelect.press("Enter");
  await expect(
    guest.getByRole("option", { name: direct, exact: true }),
  ).toBeVisible();
  for (const name of [lead, builder, checker, outsider])
    await expect(guest.getByRole("option", { name, exact: true })).toHaveCount(
      0,
    );
  await screenshot("01-reporting-menu-excludes-cycle-and-outsider");
  await guest.keyboard.press("Escape");
  await expect(
    guest.getByRole("option", { name: direct, exact: true }),
  ).toHaveCount(0);
  await save();
  assert.deepEqual(
    edges(findTeam((await persisted()).personal)),
    expectedEdges(ids),
  );
  await screenshot("02-saved-three-level-tree-light-en");
  report.checks.push(
    "Created individual profiles and a team in native settings; saved a multi-level tree; Enter/Escape work and invalid manager options are excluded.",
  );

  await app.close();
  await launch();
  await openAgents();
  await openTeam();
  assert.deepEqual(await expectTree(), ids);
  report.checks.push(
    "The exact hierarchy survives closing and restarting Electron into the same isolated profile.",
  );

  const projectA = await importProject("Organization QA A");
  const projectB = await importProject("Organization QA B");
  await projectAgents(projectA);
  await exactButton("Create project override").click();
  await expect(exactButton("Remove project override")).toBeVisible();
  await expectTree();
  await move(checker, lead);
  await expectTree(lead);
  await save();
  let state = await persisted();
  assert.deepEqual(edges(findTeam(state.personal)), expectedEdges(ids));
  assert.deepEqual(
    edges(findTeam(state.projects[projectA])),
    expectedEdges(ids, "lead"),
  );
  await projectAgents(projectB);
  await expect(exactButton("Create project override")).toBeVisible();
  await expectTree();

  await projectAgents(projectA);
  await expectTree(lead);
  await move(checker, builder);
  await guest
    .getByRole("button", { name: `Remove ${builder}`, exact: true })
    .click();
  await expect(manager(builder)).toHaveCount(0);
  await expect(manager(checker)).toContainText(direct);
  assert.equal((await node(checker)).parent, null);
  await save();
  state = await persisted();
  assert.deepEqual(edges(findTeam(state.projects[projectA])), {});
  assert.deepEqual(edges(findTeam(state.personal)), expectedEdges(ids));
  await exactButton("Remove project override").click();
  const reset = guest.getByRole("dialog", {
    name: "Remove project override?",
    exact: true,
  });
  await expect(reset).toBeVisible();
  await exactButton("Confirm", reset).click();
  await expect(reset).toBeHidden();
  await expect(exactButton("Create project override")).toBeVisible();
  await expectTree();
  assert.equal(findTeam((await persisted()).projects[projectA]), undefined);
  report.checks.push(
    "Moving a line affects only its project override; another project retains the personal hierarchy; removing a manager returns reports to the root; reset restores the inherited tree.",
  );

  await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
  await page.evaluate(() => localStorage.setItem("yomni.locale", "zh-CN"));
  await page.reload();
  await resizeNativeWorkbench(app, page, 820, 720);
  await openAgents("zh-CN");
  await openTeam("zh-CN");
  await expectTree(builder, "zh-CN");
  await organization("zh-CN").scrollIntoViewIfNeeded();
  const dimensions = await organization("zh-CN").evaluate((element) => ({
    width: element.clientWidth,
    scrollWidth: element.scrollWidth,
    colorScheme: getComputedStyle(element).colorScheme,
  }));
  assert(dimensions.width > 0);
  assert(
    dimensions.scrollWidth <= dimensions.width + 1,
    JSON.stringify(dimensions),
  );
  assert.equal(dimensions.colorScheme, "dark");
  await screenshot("03-organization-dark-zh-820");
  report.checks.push(
    "Localized Chinese controls, actual native client area 820×720, dark mode and no horizontal overflow in the reporting tree.",
  );
  assert.deepEqual(report.rendererErrors, []);
  report.passed = true;
} catch (error) {
  report.error = error.stack;
  await screenshot("failure", guest ?? page).catch(() => {});
  throw error;
} finally {
  await writeFile(
    join(evidence, "report.json"),
    `${JSON.stringify(report, null, 2)}\n`,
  );
  await app?.close().catch(() => {});
  await writeFile(join(evidence, "application.log"), applicationLogs.join(""));
}
