import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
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
  `companion-group-${Date.now()}`,
);
const profile = join(evidence, "profile");
const bootstrap = join(evidence, "bootstrap.mjs");
const configuration = join(evidence, "default.yml");
const baseUrl =
  process.env.YOMNI_GROUP_QA_BASE_URL ?? "http://127.0.0.1:11434/v1";
const model = process.env.YOMNI_GROUP_QA_MODEL ?? "workbot-qwen3-coder:30b-16k";
const apiKey = process.env.YOMNI_GROUP_QA_API_KEY ?? "ollama";
const groupName = "Delivery group";
const expectedOutput = "TRIAGE_OK four rows";
const approvalTimeout = 150_000;
const expectedAuthors = ["Builder", "Checker", "Lead"];
const report = { model, approvals: [], rendererErrors: [] };
const applicationLogs = [];
let app, page;

const plugins =
  process.env.YOMNI_GROUP_QA_PLUGIN_DIR ?? (await prepareBundledPlugins());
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
  `import { app } from 'electron';\napp.setPath('userData', ${JSON.stringify(profile)});\nawait import(${JSON.stringify(pathToFileURL(join(root, "out", "main", "index.js")).href)});\n`,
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

const launch = async () => {
  app = await _electron.launch({
    args: [bootstrap],
    cwd: root,
    env,
    timeout: 60_000,
  });
  for (const stream of [app.process().stdout, app.process().stderr]) {
    stream?.on("data", (chunk) => applicationLogs.push(String(chunk)));
  }
  page = await workbenchPage(app);
  page.setDefaultTimeout(18_000);
  page.on("pageerror", (error) => report.rendererErrors.push(error.message));
};
const screenshot = (name) =>
  page.screenshot({ path: join(evidence, name), animations: "disabled" });
const enterCompanionMode = async (label) => {
  const mode = page
    .locator(".workspace-mode-switch")
    .filter({ visible: true })
    .first();
  await mode.getByRole("tab", { name: label, exact: true }).click();
};
const group = () => page.getByRole("region", { name: groupName, exact: true });
const composer = () => group().getByLabel("Message group", { exact: true });
const botPosts = () => group().locator('[data-author="companion"]');

async function createCompanion(name, prompt, tools) {
  await page
    .getByRole("button", { name: "New companion", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill(name);
  await dialog
    .getByLabel("Standing instructions", { exact: true })
    .fill(prompt);
  await dialog.getByRole("combobox", { name: "Tools", exact: true }).click();
  await page.getByRole("option", { name: "Choose tools", exact: true }).click();
  const allowed = dialog.getByRole("combobox", {
    name: "Allowed tools",
    exact: true,
  });
  for (const tool of tools) {
    await allowed.fill(tool);
    await page.getByRole("option", { name: tool, exact: true }).click();
  }
  if (
    await page
      .getByRole("listbox", { name: "Allowed tools", exact: true })
      .isVisible()
  )
    await allowed.press("Escape");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
}

async function sendTo(name, message) {
  await composer().fill(`@${name.slice(0, 3)}`);
  await expect(
    group().getByRole("option", { name, exact: true }),
  ).toBeVisible();
  await composer().press("Enter");
  await composer().press("End");
  await composer().pressSequentially(message[0]);
  const prefix = await composer().inputValue();
  assert.match(prefix, new RegExp(`^@${name} `));
  await page.keyboard.insertText(message.slice(1));
  await group().getByRole("button", { name: "Send", exact: true }).click();
}

async function settle(expected, allowed) {
  const cards = group().locator(".yomni-group-approval");
  const processed = new Set();
  await expect
    .poll(
      async () => {
        for (const card of await cards.all()) {
          const details = await card
            .locator("pre")
            .first()
            .textContent({ timeout: 500 })
            .catch(() => null);
          if (!details) continue;
          const approval = JSON.parse(details);
          const title = await card.getAttribute("aria-label");
          assert(
            allowed(approval, title),
            `Unexpected approval for ${expected}: ${title} ${JSON.stringify(approval)}`,
          );
          const button = card.getByRole("button", {
            name: "Approve once",
            exact: true,
          });
          const key = JSON.stringify(approval);
          if (!processed.has(key) && (await button.isEnabled())) {
            processed.add(key);
            report.approvals.push({ member: expected, title, input: approval });
            await screenshot(
              `approval-${report.approvals.length}-${expected}.png`,
            );
            await button.click();
            break;
          }
        }
        return (
          (await botPosts().count()) ===
            expectedAuthors.indexOf(expected) + 1 &&
          (await composer().isEnabled())
        );
      },
      { timeout: approvalTimeout, intervals: [300, 500] },
    )
    .toBe(true);
  await expect(botPosts().last()).toContainText(expected);
  await expect(botPosts().last().locator("[data-status]")).toHaveCount(0);
}

try {
  console.log(evidence);
  await launch();
  await page.evaluate(() => localStorage.setItem("yomni.locale", "en"));
  await nativeServiceCall(page, "appearance", "setMode", { mode: "light" });
  await page.reload();
  const setupModel = (method, input) =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      "modelOperations",
      method,
      input,
    );
  const connection = await setupModel("save", {
    name: "Group delivery QA",
    protocol: "openai-chat",
    baseUrl,
    apiKey,
    defaultModel: model,
    models: [model],
    enabled: true,
  });
  await setupModel("setDefault", {
    selection: { profileId: connection.id, model, reasoningEffort: "none" },
  });
  await enterCompanionMode("Companion");
  await createCompanion(
    "Lead",
    "You are the lead. Only summarize concrete evidence reported by Builder and Checker in the current group. Do not call tools when asked for the handoff summary.",
    [],
  );
  await createCompanion(
    "Builder",
    "Do file work in the current conversation workspace. When given a CSV task, read the named source and rules and use the available filesystem tools to create the finished CSV. Report only confirmed writes.",
    ["Read file or directory", "Create file"],
  );
  await createCompanion(
    "Checker",
    "Independently verify deliverables with the requested terminal command in the current workspace. Report its actual output and exit code verbatim.",
    ["Execute terminal command"],
  );
  await page
    .getByRole("button", { name: "New group chat", exact: true })
    .click();
  await page.getByLabel("Group name", { exact: true }).fill(groupName);
  const editor = page.locator(".yomni-group-editor");
  const create = editor.getByRole("button", {
    name: "Create group",
    exact: true,
  });
  await editor.getByRole("button", { name: "Lead", exact: true }).click();
  await expect(create).toBeDisabled();
  for (const name of ["Builder", "Checker"])
    await editor.getByRole("button", { name, exact: true }).click();
  await create.click();
  await expect(composer()).toBeEnabled();
  await screenshot("01-group-light.png");
  await group()
    .getByRole("button", { name: "Open group workspace", exact: true })
    .click();
  const openWorkspace = page.getByRole("dialog", { name: /Open files/ });
  await openWorkspace
    .getByRole("button", { name: "Allow once", exact: true })
    .click();
  await expect(openWorkspace).toBeHidden();
  const workspaceParent = join(
    profile,
    "data",
    "plugins",
    "storage",
    "yomni.app-assistants",
    "group-workspaces",
  );
  await expect
    .poll(async () => (await readdir(workspaceParent).catch(() => [])).length)
    .toBe(1);
  const [workspaceId] = await readdir(workspaceParent);
  const workspace = join(workspaceParent, workspaceId, "workspace");
  await Promise.all([
    writeFile(
      join(workspace, "inbox.csv"),
      "id,customer,impact,status\nT-17,Acorn,blocked,open\nT-22,Birch,minor,open\nT-41,Cedar,blocked,open\nT-30,Dogwood,major,closed\nT-56,Elm,major,open\n",
    ),
    writeFile(
      join(workspace, "triage-rules.md"),
      "Use only open tickets. Impact blocked maps to high, major to medium, minor to low. Sort high, medium, low then by ID ascending within each priority. Write triage.csv with header id,priority and one row per open ticket.\n",
    ),
    writeFile(
      join(workspace, "verify.cjs"),
      "const assert = require('node:assert/strict');\nconst fs = require('node:fs');\nassert.deepEqual(fs.readFileSync('triage.csv','utf8').trim().split(/\\r?\\n/), ['id,priority','T-17,high','T-41,high','T-56,medium','T-22,low']);\nconsole.log('TRIAGE_OK four rows');\n",
    ),
  ]);

  await sendTo(
    "Builder",
    "Read inbox.csv and triage-rules.md using filesystem tools, then create triage.csv in this group's shared workspace. Copy only tickets whose status is open and exclude every closed ticket. The four data rows must be sorted in this exact priority order: high first, then medium, then low, with ID ascending within a priority. Confirm the relative path after the write.",
  );
  await settle("Builder", (input, title) => {
    if (typeof input?.path !== "string") return false;
    const file = resolve(workspace, input.path);
    if (["Read file or directory", "读取文件或目录"].includes(title))
      return ["inbox.csv", "triage-rules.md"].some(
        (name) => file === join(workspace, name),
      );
    return (
      ["Create file", "创建文件"].includes(title) &&
      file === join(workspace, "triage.csv")
    );
  });
  await expect(botPosts()).toHaveCount(1);
  await sendTo(
    "Checker",
    "Independently verify the file Builder delivered. Run only node verify.cjs in the shared workspace and report the exact stdout and exit code.",
  );
  await settle(
    "Checker",
    (input, title) =>
      ["Execute terminal command", "执行终端命令"].includes(title) &&
      input?.command === "node verify.cjs",
  );
  await expect(botPosts()).toHaveCount(2);
  await expect(botPosts().last()).toContainText(expectedOutput);
  const verify = await promisify(execFile)(process.execPath, ["verify.cjs"], {
    cwd: workspace,
  });
  assert.equal(verify.stdout.trim(), expectedOutput);
  await sendTo(
    "Lead",
    "Report the relative path Builder delivered and the exact output and exit code Checker observed. Use the evidence already in this group. Do not call tools.",
  );
  await settle("Lead", () => false);
  await expect(botPosts()).toHaveCount(3);
  await expect(botPosts().last()).toContainText(expectedOutput);
  await expect(botPosts().last()).toContainText("triage.csv");
  const journal = join(
    profile,
    "data",
    "plugins",
    "storage",
    "yomni.run-state",
    "state",
  );
  const logs = (
    await Promise.all(
      (await readdir(journal))
        .filter((name) => name.endsWith(".events.jsonl"))
        .map((name) => readFile(join(journal, name), "utf8")),
    )
  ).join("\n");
  const terminal = logs
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter(
      (event) =>
        event.type === "tool.finished" && event.payload.message?.content,
    )
    .map((event) => JSON.parse(event.payload.message.content))
    .find((result) => result.command === "node verify.cjs");
  assert.equal(terminal?.exitCode, 0);
  assert.equal(terminal?.output.trim(), expectedOutput);
  report.outcome = {
    workspace,
    deliverable: "triage.csv",
    stdout: expectedOutput,
    exitCode: 0,
    authors: expectedAuthors,
  };
  await screenshot("02-group-delivery.png");
  await group()
    .getByRole("button", { name: "Edit group", exact: true })
    .click();
  const edit = page.getByRole("dialog");
  await edit.getByRole("button", { name: "Checker", exact: true }).click();
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    group().getByRole("list", { name: "Members" }),
  ).not.toContainText("Checker");
  await app.close();
  await launch();
  const groupSidebar = page.getByRole("region", { name: "Group chats" });
  if (!(await groupSidebar.isVisible())) await enterCompanionMode("Companion");
  await groupSidebar
    .getByRole("button", { name: groupName, exact: true })
    .click();
  await expect(botPosts()).toHaveCount(3);
  await expect(botPosts().last()).toContainText(expectedOutput);
  await expect(
    group().getByRole("list", { name: "Members" }),
  ).not.toContainText("Checker");
  await expect(botPosts().nth(1)).toContainText("Checker");
  await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
  await page.evaluate(() => localStorage.setItem("yomni.locale", "zh-CN"));
  await page.reload();
  await resizeNativeWorkbench(app, page, 820, 730);
  const chineseSidebar = page.getByRole("region", {
    name: "群聊",
    exact: true,
  });
  if (!(await chineseSidebar.isVisible())) await enterCompanionMode("伙伴");
  await chineseSidebar
    .getByRole("button", { name: groupName, exact: true })
    .click();
  await expect(group().getByLabel("发送群消息", { exact: true })).toBeVisible();
  await screenshot("03-group-restart-dark-zh.png");
  report.restarted = true;
  assert.deepEqual(report.rendererErrors, []);
  report.passed = true;
} catch (error) {
  report.error = error.stack;
  await screenshot("failure.png").catch(() => {});
  throw error;
} finally {
  await writeFile(
    join(evidence, "report.json"),
    `${JSON.stringify(report, null, 2)}\n`,
  );
  await app?.close().catch(() => {});
  await writeFile(join(evidence, "application.log"), applicationLogs.join(""));
}
