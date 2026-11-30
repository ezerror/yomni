import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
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
  `work-bot-delivery-${Date.now()}`,
);
const profile = join(evidence, "profile");
const bootstrap = join(evidence, "bootstrap.mjs");
const configuration = join(evidence, "default.yml");
const storage = join(profile, "data", "plugins", "storage");
const model =
  process.env.YOMNI_WORKBOT_QA_MODEL ?? "workbot-qwen3-coder:30b-16k";
const modelBase = new URL(
  process.env.YOMNI_WORKBOT_QA_BASE_URL ?? "http://127.0.0.1:11434",
);
assert(
  ["127.0.0.1", "[::1]", "localhost"].includes(modelBase.hostname),
  "This real-model fixture runs only against a local server",
);
const plugins =
  process.env.YOMNI_WORKBOT_QA_PLUGIN_DIR ?? (await prepareBundledPlugins());
const segment = process.env.YOMNI_WORKBOT_QA_SEGMENT ?? "both";
assert(["group", "organization", "both"].includes(segment));
const groupName = "Release operations";
const teamName = "Release delivery team";
const output = "RELEASE_OK four rows";
const expectedCsv = [
  "id,priority",
  "T-17,high",
  "T-41,high",
  "T-56,medium",
  "T-22,low",
];
const reports = {
  model,
  temperature: 0,
  segment,
  approvals: [],
  requests: [],
  rendererErrors: [],
  screenshots: [],
};
const applicationLogs = [];
let app, page, agentSettings;
let stage = "setup";
let failureArmed = false;
let organizationIds;

const roleNames = [
  "Lead",
  "Builder",
  "Checker",
  "OrgManager",
  "OrgBuilder",
  "OrgGuard",
  "OrgChecker",
  "OrgCoordinator",
];
const organizationMembers = [
  "OrgManager",
  "OrgBuilder",
  "OrgGuard",
  "OrgChecker",
];
const rolePatterns = (name) => [
  `QA_WORKBOT_ROLE_${name}`,
  `You are ${JSON.stringify(name)}, the current recipient`,
  `You are ${name}, the current recipient`,
];
const server = createServer(async (request, response) => {
  try {
    if (!["/v1/models", "/v1/chat/completions"].includes(request.url)) {
      response.writeHead(404).end();
      return;
    }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    let forwardedBody = body;
    if (body) {
      const parsed = JSON.parse(body);
      if (request.url === "/v1/chat/completions")
        forwardedBody = Buffer.from(
          JSON.stringify({ ...parsed, temperature: reports.temperature }),
        );
      const sent = parsed.messages ?? [];
      const content = (message) =>
        typeof message?.content === "string"
          ? message.content
          : JSON.stringify(message?.content ?? "");
      const controlledMessages = sent
        .filter((entry) => entry.role === "system")
        .map(content)
        .join("\n");
      const latestUser = content(
        sent.findLast((entry) => entry.role === "user"),
      );
      const role =
        roleNames.find((name) =>
          controlledMessages.includes(rolePatterns(name)[0]),
        ) ??
        roleNames.find((name) =>
          rolePatterns(name)
            .slice(1)
            .some((pattern) => latestUser.includes(pattern)),
        );
      const reject =
        failureArmed && stage === "group-retry" && role === "Checker";
      const tools = parsed.tools?.map((tool) => tool.function?.name) ?? [];
      reports.requests.push({
        stage,
        role,
        model: parsed.model,
        tools,
        injectedFailure: reject,
      });
      console.log(
        `[${stage}] ${role ?? "unclassified model request"}, advertised tools ${tools.join(", ") || "none"}${reject ? ", injected failure" : ""}`,
      );
      if (reject) {
        failureArmed = false;
        response.writeHead(400, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            error: {
              type: "invalid_request_error",
              message: "Work bot acceptance injected an upstream failure",
            },
          }),
        );
        return;
      }
    }
    const upstream = await fetch(new URL(request.url, modelBase), {
      method: request.method,
      ...(forwardedBody ? { body: forwardedBody } : {}),
      headers: {
        "content-type": request.headers["content-type"] ?? "application/json",
      },
    });
    response.writeHead(upstream.status, {
      "content-type":
        upstream.headers.get("content-type") ?? "application/json",
    });
    if (upstream.body)
      await pipeline(Readable.fromWeb(upstream.body), response);
    else response.end();
  } catch (error) {
    if (!response.headersSent) response.writeHead(502).end(String(error));
    else response.destroy();
  }
});

const screenshot = async (name, target = page) => {
  const path = join(evidence, `${name}.png`);
  await target.screenshot({ path, animations: "disabled" });
  reports.screenshots.push(path);
};
const nativeCall = (alias, method, input) =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    alias,
    method,
    input,
  );
const button = (target, name) =>
  target.getByRole("button", { name, exact: true });
const group = () => page.getByRole("region", { name: groupName, exact: true });
const groupComposer = (zh = false) =>
  group().getByLabel(zh ? "发送群消息" : "Message group", { exact: true });
const groupPosts = (author) =>
  group().locator(`.yomni-group-entry[data-author="${author}"]`);

async function setAppearance(mode, locale) {
  await nativeServiceCall(page, "appearance", "setMode", { mode });
  await page.evaluate(
    (locale) => localStorage.setItem("yomni.locale", locale),
    locale,
  );
  await page.reload();
}

async function chooseMode(label) {
  await page
    .locator(".workspace-mode-switch:visible")
    .first()
    .getByRole("tab", { name: label, exact: true })
    .click();
}

async function createCompanion(name, instructions, tools) {
  await button(page, "New companion").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill(name);
  await dialog
    .getByLabel("Standing instructions", { exact: true })
    .fill(`QA_WORKBOT_ROLE_${name}. ${instructions}`);
  await selectTools(dialog, tools);
  await button(dialog, "Save").click();
  await expect(dialog).toBeHidden();
}

async function selectTools(target, tools) {
  await target.getByRole("combobox", { name: "Tools", exact: true }).click();
  await target
    .getByRole("option", { name: "Choose tools", exact: true })
    .click();
  if (!tools.length) return;
  const picker = target.getByRole("combobox", {
    name: "Allowed tools",
    exact: true,
  });
  for (const tool of tools) {
    await picker.fill(tool);
    await target.getByRole("option", { name: tool, exact: true }).click();
  }
  await picker.press("Escape");
}

async function installFixture(workspace) {
  await Promise.all([
    writeFile(
      join(workspace, "inbox.csv"),
      "id,customer,impact,status\nT-17,Acorn,blocked,open\nT-22,Birch,minor,open\nT-41,Cedar,blocked,open\nT-30,Dogwood,major,closed\nT-56,Elm,major,open\n",
    ),
    writeFile(
      join(workspace, "triage-rules.md"),
      "Use only open tickets. Impact blocked maps to high, major to medium, minor to low. Sort high, medium, low then by ID ascending. Write triage.csv with header id,priority and one row per open ticket.\n",
    ),
    writeFile(
      join(workspace, "verify.cjs"),
      `const assert = require('node:assert/strict');\nconst fs = require('node:fs');\nassert.deepEqual(fs.readFileSync('triage.csv','utf8').trim().split(/\\r?\\n/), ${JSON.stringify(expectedCsv)});\nconsole.log(${JSON.stringify(output)});\n`,
    ),
    writeFile(
      join(workspace, "reject.cjs"),
      "require('node:fs').writeFileSync('approval-must-not-create.txt', 'Unexpected execution\\n');\n",
    ),
  ]);
}

async function verifyFixture(workspace) {
  const file = join(workspace, "triage.csv");
  const csv = await readFile(file, "utf8");
  assert.deepEqual(csv.trim().split(/\r?\n/), expectedCsv);
  const verified = await promisify(execFile)(process.execPath, ["verify.cjs"], {
    cwd: workspace,
  });
  assert.equal(verified.stdout.trim(), output);
  return { file, sha256: createHash("sha256").update(csv).digest("hex") };
}

async function readEvents() {
  const state = join(storage, "yomni.run-state", "state");
  const files = (await readdir(state).catch(() => [])).filter((name) =>
    name.endsWith(".events.jsonl"),
  );
  return (
    await Promise.all(
      files.map(async (name) =>
        (await readFile(join(state, name), "utf8"))
          .trim()
          .split(/\r?\n/)
          .filter(Boolean)
          .map(JSON.parse),
      ),
    )
  ).flat();
}

const toolResult = (event) => {
  if (event.type !== "tool.finished") return undefined;
  try {
    return JSON.parse(event.payload.message.content);
  } catch {
    return undefined;
  }
};

function verificationRuns(events) {
  return events.flatMap((event) => {
    const result = toolResult(event);
    return result?.command === "node verify.cjs"
      ? [
          {
            sessionId: event.sessionId,
            runId: event.runId,
            exitCode: result.exitCode,
            stdout: result.output?.trim(),
          },
        ]
      : [];
  });
}

async function createGroup() {
  await button(page, "New group chat").click();
  await page.getByLabel("Group name", { exact: true }).fill(groupName);
  const editor = page.locator(".yomni-group-editor");
  for (const name of ["Lead", "Builder", "Checker"])
    await button(editor, name).click();
  await button(editor, "Create group").click();
  await expect(groupComposer()).toBeEnabled();
  await expect(groupPosts("companion")).toHaveCount(0);
  await screenshot("01-group-empty-light");
  const pluginStorage = join(storage, "yomni.app-assistants");
  const rooms = JSON.parse(
    await readFile(join(pluginStorage, "group-chats.json"), "utf8"),
  );
  assert.equal(rooms.length, 1);
  assert.equal(rooms[0].name, groupName);
  const workspace = join(
    pluginStorage,
    "group-workspaces",
    rooms[0].id,
    "workspace",
  );
  await mkdir(workspace, { recursive: true });
  return workspace;
}

async function groupSend(input) {
  const composer = groupComposer();
  await composer.fill("@Le");
  await expect(
    group().getByRole("option", { name: "Lead", exact: true }),
  ).toBeVisible();
  await composer.press("Enter");
  await composer.press("End");
  await composer.pressSequentially(input[0]);
  await page.keyboard.insertText(input.slice(1));
  await expect(composer).toHaveValue(`@Lead ${input}`);
  await button(group(), "Send").click();
}

function allowFixtureTool(workspace, title, input) {
  if (typeof input?.path === "string") {
    const target = resolve(workspace, input.path);
    if (title === "Read file or directory")
      return ["inbox.csv", "triage-rules.md"].some(
        (name) => target === join(workspace, name),
      );
    if (title === "Create file")
      return target === join(workspace, "triage.csv");
  }
  return (
    title === "Execute terminal command" && input?.command === "node verify.cjs"
  );
}

async function settleGroup(workspace, ready) {
  const cards = group().locator(".yomni-group-approval");
  const clicked = new Set();
  await expect
    .poll(
      async () => {
        for (const card of await cards.all()) {
          const detail = await card
            .locator("pre")
            .first()
            .textContent({ timeout: 350 })
            .catch(() => null);
          if (!detail) continue;
          const title = await card.getAttribute("aria-label");
          const input = JSON.parse(detail);
          const allow = allowFixtureTool(workspace, title, input);
          const key = JSON.stringify([title, input.path, input.command]);
          const decision = button(card, allow ? "Approve once" : "Reject");
          if (!clicked.has(key) && (await decision.isEnabled())) {
            const by = await card
              .locator("xpath=ancestor::*[@data-author='companion']")
              .locator(":scope > header .yomni-group-entry-identity strong")
              .first()
              .innerText();
            assert.equal(by, input.command ? "Checker" : "Builder");
            if (!allow) {
              assert(
                input.command &&
                  verificationRuns(await readEvents()).some(
                    ({ exitCode, stdout }) =>
                      exitCode === 0 && stdout === output,
                  ),
                `Unexpected group approval before a successful verification: ${title} ${detail}`,
              );
            }
            clicked.add(key);
            reports.approvals.push({
              stage,
              member: by,
              title,
              input,
              allow,
            });
            await screenshot(`${stage}-approval-${clicked.size}-${by}`);
            await decision.press("Enter");
            break;
          }
        }
        return await ready();
      },
      { timeout: 360_000, intervals: [300, 500] },
    )
    .toBe(true);
}

async function botAuthors() {
  return groupPosts("companion")
    .locator(":scope > header .yomni-group-entry-identity strong")
    .allTextContents();
}

async function runGroup() {
  stage = "group-setup";
  await chooseMode("Companion");
  await createCompanion(
    "Lead",
    "On new user intake, output only the single handoff line the user supplies. Do not add a second handoff or use any tool.",
    [],
  );
  await createCompanion(
    "Builder",
    "Read inbox.csv and triage-rules.md with the read tool, then use the create-file tool to write only triage.csv. Include only the four open tickets and sort high before medium before low, then by ID within each priority. After the successful write, do not call any more tools. Only Checker can run the existing verifier. Finish your visible reply with this exact line: Handoff: @Checker Run only node verify.cjs and report the real stdout and exit code.",
    ["Read file or directory", "Create file"],
  );
  await createCompanion(
    "Checker",
    "Call terminal_execute directly with command 'node verify.cjs' and description 'Verify triage.csv'. The verifier checks the file itself. Do not list, read or re-check any files. Once the verifier returns, report its exact stdout and exit code in a visible final reply without another tool call or handoff.",
    ["Execute terminal command"],
  );
  const workspace = await createGroup();
  await installFixture(workspace);
  stage = "group-handoff";
  await groupSend(
    "Deliver triage.csv in the shared workspace, with verification delegated after the write. Lead, start by replying with exactly the following line, as plain text.\nHandoff: @Builder Read both inputs, write triage.csv with four open tickets sorted high, medium, low, then by ID, and hand off verification to Checker.",
  );
  const checkerPosts = groupPosts("companion").filter({
    has: page
      .locator(".yomni-group-entry-identity strong")
      .filter({ hasText: /^Checker$/ }),
  });
  const checkerReported = async () =>
    (await groupComposer().isEnabled()) &&
    (await checkerPosts.count()) > 0 &&
    ((await checkerPosts.last().textContent()) ?? "").includes(output);
  await settleGroup(workspace, checkerReported);
  const authors = await botAuthors();
  const returnedToLead = authors.length === 4;
  assert.deepEqual(authors, [
    "Lead",
    "Builder",
    "Checker",
    ...(returnedToLead ? ["Lead"] : []),
  ]);
  await expect(groupPosts("user")).toHaveCount(1);
  const handoff = group().locator("[data-handoff]");
  const senders = ["Lead", "Builder", ...(returnedToLead ? ["Checker"] : [])];
  await expect(handoff).toHaveCount(senders.length);
  for (const [index, sender] of senders.entries())
    await expect(handoff.nth(index)).toContainText(sender);
  const delivered = await verifyFixture(workspace);
  await screenshot("02-group-handoff-delivered-light");

  stage = "group-retry";
  failureArmed = true;
  await groupSend(
    "Verify existing triage.csv again without changing it. Lead, reply with exactly the following line, as plain text.\nHandoff: @Checker Run node verify.cjs once and report the exact result.",
  );
  const failed = groupPosts("companion").filter({
    has: page.locator('[data-status="failed"]'),
  });
  await expect(failed).toHaveCount(1, { timeout: 240_000 });
  await expect(failed).toContainText("Checker");
  await expect(failed).not.toContainText(
    "Work bot acceptance injected an upstream failure",
  );
  assert.equal(
    reports.requests.filter((entry) => entry.injectedFailure).length,
    1,
  );
  await screenshot("03-group-failed-member-light");
  const previousRequests = reports.requests.length;
  const preRetryUsers = await groupPosts("user").count();
  await button(failed, "Retry Checker").press("Enter");
  await settleGroup(workspace, checkerReported);
  assert.deepEqual(
    [
      ...new Set(
        reports.requests.slice(previousRequests).map(({ role }) => role),
      ),
    ],
    ["Checker"],
  );
  assert.equal(await groupPosts("user").count(), preRetryUsers);
  assert.deepEqual(await verifyFixture(workspace), delivered);
  const terminals = verificationRuns(await readEvents());
  assert.equal(terminals.length, 2);
  assert(
    terminals.every((item) => item.exitCode === 0 && item.stdout === output),
  );
  reports.group = {
    delivered,
    terminals,
    authors: await botAuthors(),
    injectedFailure:
      "one model HTTP 400 for Checker; all other completions were generated by the real local model at temperature 0",
  };
  await screenshot("04-group-retry-completed-light");
  await setAppearance("dark", "zh-CN");
  await resizeNativeWorkbench(app, page, 820, 720);
  const sidebar = page.getByRole("region", { name: "群聊" });
  if (!(await sidebar.isVisible())) await chooseMode("伙伴");
  await button(sidebar, groupName).click();
  await expect(groupComposer(true)).toBeEnabled();
  await expect(groupPosts("user")).toHaveCount(2);
  const layout = await group().evaluate((element) => ({
    width: element.clientWidth,
    scrollWidth: element.scrollWidth,
    scheme: getComputedStyle(element).colorScheme,
  }));
  assert(layout.scrollWidth <= layout.width + 1, JSON.stringify(layout));
  assert.equal(layout.scheme, "dark");
  await screenshot("05-group-dark-zh-820");
}

async function openAgentsSettings() {
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 30_000,
  });
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("yomni.open-settings")),
  );
  await button(page.locator(".settings-nav"), "Agents").click();
  let settings;
  await expect
    .poll(
      async () => {
        for (const candidate of app.context().pages().reverse()) {
          if (
            candidate.url().startsWith("yomni-plugin-ui:") &&
            candidate.url().includes("settings.html") &&
            (await button(candidate, "New agent")
              .isVisible()
              .catch(() => false))
          ) {
            settings = candidate;
            return true;
          }
        }
        return false;
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  settings.on("pageerror", (error) =>
    reports.rendererErrors.push(error.message),
  );
  agentSettings = settings;
  return settings;
}

async function saveAgent(settings) {
  await button(settings, "Save changes").click();
  await expect(settings.getByRole("status")).toContainText(
    "Saved. Applies to new conversations.",
  );
}

async function setAgentTools(settings, tools) {
  await settings
    .getByRole("combobox", { name: "Tool scope", exact: true })
    .click();
  await settings
    .getByRole("option", { name: "Custom tools", exact: true })
    .click();
  if (!tools.length) return;
  const picker = settings.getByRole("combobox", {
    name: "Allowed tools",
    exact: true,
  });
  const labels = {
    "Read file or directory": [
      "Read file or directory",
      "读取文件或目录",
      "filesystem_read",
    ],
    "Create file": ["Create file", "创建文件", "filesystem_create"],
    "Execute terminal command": [
      "Execute terminal command",
      "执行终端命令",
      "terminal_execute",
    ],
  };
  await picker.scrollIntoViewIfNeeded();
  for (const tool of tools) {
    await picker.fill("");
    if ((await picker.getAttribute("aria-expanded")) !== "true")
      await picker.click();
    const options = settings
      .getByRole("listbox", { name: "Allowed tools", exact: true })
      .getByRole("option");
    await expect(options.first()).toBeVisible();
    const names = (await options.allTextContents()).map((name) => name.trim());
    const chosen = labels[tool].find((name) => names.includes(name));
    assert(
      chosen,
      `Could not find ${tool} in Agents' allowed tool catalog: ${names.join(", ")}`,
    );
    await picker.fill(chosen);
    const option = settings.getByRole("option", { name: chosen, exact: true });
    await expect(option).toHaveAttribute("data-active", "true");
    await picker.press("Enter");
  }
  await picker.press("Escape");
}

async function createAgent(settings, name, prompt, tools) {
  await button(settings, "New agent").click();
  await settings.getByLabel("Name", { exact: true }).fill(name);
  await settings
    .getByRole("textbox", { name: "Instructions", exact: true })
    .fill(`QA_WORKBOT_ROLE_${name}. ${toolWorkflow} ${prompt}`);
  await setAgentTools(settings, tools);
  await saveAgent(settings);
  await button(settings, "Agents and teams").click();
  await expect(button(settings, "New agent")).toBeVisible();
}

const toolWorkflow =
  "Use exact tool names. If a tool is available through Find tools, first use yomni_tool_search with the exact name, then call yomni_tool_call with {tool: exact name, input: arguments}. If the named function itself is advertised you may call it directly. Never create new function names.";
const delegationToolWorkflow =
  'Call agent_roles with {}. Call agent_spawn with exactly {"roleId":"<actual role ID>","task":"<assignment>","mode":"foreground"}. Call each function directly if advertised. Otherwise use yomni_tool_call with {"tool":"agent_roles","input":{}} or {"tool":"agent_spawn","input":{"roleId":"<actual role ID>","task":"<assignment>","mode":"foreground"}}.';

async function createTeam(settings) {
  await button(settings, "New team").click();
  await settings.getByLabel("Name", { exact: true }).fill(teamName);
  await settings
    .getByRole("textbox", { name: "Instructions", exact: true })
    .fill(
      `QA_WORKBOT_ROLE_OrgCoordinator. ${toolWorkflow} ${delegationToolWorkflow} You are the team coordinator. List your direct reports, then assign OrgManager the whole release work order, asking it to use its direct reports and return their results. Do not call work tools or delegate directly to any grandchild. Report the actual verified relative path, stdout and exit code after your direct report finishes.`,
    );
  await setAgentTools(settings, []);
  const picker = settings.getByRole("combobox", {
    name: "Select members",
    exact: true,
  });
  await picker.scrollIntoViewIfNeeded();
  for (const name of organizationMembers) {
    await picker.fill(name);
    await expect(
      settings.getByRole("option", { name, exact: true }),
    ).toBeVisible();
    await picker.press("Enter");
    await expect(button(settings, `Remove ${name}`)).toBeVisible();
  }
  await picker.press("Escape");
  const structure = settings.getByRole("region", {
    name: "Organization",
    exact: true,
  });
  for (const name of organizationMembers.slice(1)) {
    const manager = structure.getByRole("combobox", {
      name: `Reports to: ${name}`,
      exact: true,
    });
    await manager.press("Enter");
    await settings
      .getByRole("option", { name: "OrgManager", exact: true })
      .click();
    await expect(manager).toContainText("OrgManager");
  }
  await saveAgent(settings);
  await structure.scrollIntoViewIfNeeded();
  await screenshot("06-organization-before-run-light", settings);
}

async function openOrganizationChild(name, within = page) {
  const open = button(within, `View subagent ${name}`);
  const owner = name === "OrgManager" ? "OrgCoordinator" : "OrgManager";
  const seen = new Set();
  await expect
    .poll(
      async () => {
        if (await open.isVisible()) return true;
        for (const approval of await within
          .locator(".yomni-agent-tool-approval:visible")
          .all()) {
          const content = await approval.innerText();
          const label = content.match(
            /\b(List team members|Delegate task)\b/,
          )?.[1];
          if (!label || seen.has(content)) continue;
          if (label === "Delegate task")
            assert(
              content.includes(organizationIds[name]),
              `Unexpected delegation while waiting for ${name}: ${content}`,
            );
          seen.add(content);
          reports.approvals.push({
            stage,
            member: owner,
            title: label,
            allow: true,
          });
          await screenshot(`org-approval-${owner}-${name}-${seen.size}`);
          await button(approval, "Allow").press("Enter");
          break;
        }
        return false;
      },
      { timeout: 150_000, intervals: [300, 500] },
    )
    .toBe(true);
  await open.click();
  const child = page.locator(
    `.child-conversation-panel[aria-label=${JSON.stringify(name)}]:visible`,
  );
  await expect(child).toBeVisible({ timeout: 30_000 });
  return child;
}

async function settleOrganization(panel, member, expected) {
  const approval = panel.locator(".yomni-agent-tool-approval:visible");
  for (const options of expected) {
    await expect(approval).toBeVisible({ timeout: 150_000 });
    await expect(approval).toContainText(options.match, { timeout: 10_000 });
    reports.approvals.push({
      stage,
      member,
      match: options.match.source,
      allow: options.allow,
    });
    await screenshot(`org-approval-${member}-${options.name}`);
    await button(approval, options.allow ? "Allow" : "Deny").press("Enter");
    await expect(approval.filter({ hasText: options.match })).toBeHidden();
    if (options.after) await options.after();
  }
}

async function persistedDelegations() {
  const directory = join(storage, "yomni.conversations", "records");
  const files = (await readdir(directory)).filter((name) =>
    name.endsWith(".jsonl"),
  );
  const edges = await Promise.all(
    files.map(async (name) => {
      const first = JSON.parse(
        (await readFile(join(directory, name), "utf8")).split(/\r?\n/, 1)[0],
      );
      const source =
        first.action?.value?.initial?.preferences?.references?.workflow
          ?.delegationSource;
      const execution =
        first.action?.value?.initial?.preferences?.references?.workflow
          ?.delegateExecution;
      return source?.owner === "yomni.agents"
        ? {
            sessionId: first.action.value.id,
            ...source,
            toolIds: execution?.toolIds,
          }
        : undefined;
    }),
  );
  return edges.filter(Boolean);
}

async function runOrganization() {
  stage = "org-setup";
  await setAppearance("light", "en");
  await chooseMode("Coding");
  const workspace = join(evidence, "Release organization project");
  await mkdir(workspace);
  await installFixture(workspace);
  await nativeCall("projectOperations", "importDirectory", {
    path: workspace,
    displayName: "Release organization project",
  });
  const projects = await nativeCall("projects", "list", {});
  const project = projects.items.find(
    (entry) => entry.name === "Release organization project",
  );
  assert(project, "Local release project is in the project catalog");
  await nativeCall("projectOperations", "select", { id: project.id });
  await page.reload();
  const settings = await openAgentsSettings();
  await createAgent(
    settings,
    "OrgManager",
    `${delegationToolWorkflow} List the three direct reports. Assign OrgBuilder to read inbox.csv and triage-rules.md and create triage.csv, with four open tickets ordered high, medium, low and then ID within each priority. After Builder completes, assign OrgGuard to request only node reject.cjs once and report denial without retrying. After Guard settles, assign OrgChecker to run only node verify.cjs and report its actual stdout and exit code. Use three separate delegated runs. Do no file or terminal work yourself. Return the actual file, denial result and verification to your coordinator.`,
    [],
  );
  await createAgent(
    settings,
    "OrgBuilder",
    "Read inbox.csv and then triage-rules.md with filesystem_read. Include only the four open tickets. Process blocked tickets as high first, major tickets as medium second, and minor tickets as low last. Sort by ID within each priority. Check that high rows precede medium rows and medium rows precede low rows before using filesystem_create to write triage.csv. Return its path after the confirmed write. Use no terminal.",
    ["Read file or directory", "Create file"],
  );
  await createAgent(
    settings,
    "OrgGuard",
    'Call the advertised terminal_execute function directly, once, with {"command":"node reject.cjs","description":"Request release approval probe"}. Wait for the actual approval result. If denied, report that the command did not run. Do not retry or call any other tools.',
    ["Execute terminal command"],
  );
  await createAgent(
    settings,
    "OrgChecker",
    'Call the advertised terminal_execute function directly with {"command":"node verify.cjs","description":"Verify the release triage file"}. Report its actual exit code and stdout verbatim after it returns. Do not edit files or call any other tools.',
    ["Execute terminal command"],
  );
  await createTeam(settings);
  const agents = JSON.parse(
    await readFile(join(storage, "yomni.agents", "agents.json"), "utf8"),
  );
  organizationIds = Object.fromEntries(
    agents.personal
      .filter((record) => organizationMembers.includes(record.name))
      .map((record) => [record.name, record.id]),
  );
  assert.equal(Object.keys(organizationIds).length, organizationMembers.length);
  await page.reload();
  const chooser = button(page, "Choose an assistant or team");
  await expect(chooser).toBeEnabled({ timeout: 30_000 });
  await chooser.press("ArrowDown");
  await page.keyboard.press("Escape");
  await chooser.click();
  await page.getByText(teamName, { exact: true }).click();
  await expect(chooser).toContainText(teamName);
  stage = "org-delivery";
  const prompt =
    "Release acceptance work order. Delegate to your direct report OrgManager. OrgManager must delegate in order to three separate workers. OrgBuilder prepares triage.csv with the four open tickets ordered high, medium, low and then by ID within each priority. OrgGuard requests only node reject.cjs once and respects operator denial. OrgChecker runs only node verify.cjs after Guard settles. The denied command must never be retried. Use agent_roles then agent_spawn with exact roleId and foreground mode on every managing level. Report the actual relative deliverable path and verifier stdout and exit code when the tasks finish.";
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  await composer.fill(prompt);
  await composer.press("Enter");

  const manager = await openOrganizationChild("OrgManager");
  const builder = await openOrganizationChild("OrgBuilder", manager);
  const read = (name) => ({
    name,
    match: new RegExp(name.replace(".", "\\.")),
    allow: true,
  });
  await settleOrganization(builder, "OrgBuilder", [
    read("inbox.csv"),
    read("triage-rules.md"),
    read("triage.csv"),
  ]);
  const back = button(page, "Back to parent");
  const managerScope = (await back.isVisible()) ? page : manager;
  const rejectedMarker = join(workspace, "approval-must-not-create.txt");
  const missingMarker = () =>
    assert.rejects(readFile(rejectedMarker), { code: "ENOENT" });
  const guard = await openOrganizationChild("OrgGuard", managerScope);
  await settleOrganization(guard, "OrgGuard", [
    {
      name: "deny",
      match: /node reject\.cjs/,
      allow: false,
      after: missingMarker,
    },
  ]);
  const checker = await openOrganizationChild("OrgChecker", managerScope);
  await settleOrganization(checker, "OrgChecker", [
    { name: "verify", match: /node verify\.cjs/, allow: true },
  ]);
  const delegation = await persistedDelegations();
  const orgManager = delegation.find((edge) => edge.agentName === "OrgManager");
  const orgBuilder = delegation.find((edge) => edge.agentName === "OrgBuilder");
  const orgGuard = delegation.find((edge) => edge.agentName === "OrgGuard");
  const orgChecker = delegation.find((edge) => edge.agentName === "OrgChecker");
  assert(
    orgManager && orgBuilder && orgGuard && orgChecker,
    "A durable native delegation record exists for each role",
  );
  await expect
    .poll(
      async () =>
        (await readEvents()).some(
          (event) =>
            event.sessionId === orgManager.parentSessionId &&
            event.type === "run.completed",
        ),
      { timeout: 150_000 },
    )
    .toBe(true);
  const delivered = await verifyFixture(workspace);
  await missingMarker();
  assert.equal(orgBuilder.parentSessionId, orgManager.sessionId);
  assert.equal(orgGuard.parentSessionId, orgManager.sessionId);
  assert.equal(orgChecker.parentSessionId, orgManager.sessionId);
  assert.equal(orgBuilder.parentRunId, orgGuard.parentRunId);
  assert.equal(orgBuilder.parentRunId, orgChecker.parentRunId);
  assert.notEqual(orgManager.parentSessionId, orgManager.sessionId);
  assert.deepEqual(orgManager.toolIds, []);
  assert.deepEqual(orgBuilder.toolIds, [
    "filesystem_create",
    "filesystem_read",
  ]);
  assert.deepEqual(orgGuard.toolIds, ["terminal_execute"]);
  assert.deepEqual(orgChecker.toolIds, ["terminal_execute"]);
  const events = await readEvents();
  const roleNames = (sessionId) =>
    events
      .filter((event) => event.sessionId === sessionId)
      .map(toolResult)
      .find((value) => Array.isArray(value?.roles))
      ?.roles.map((role) => role.name)
      .sort();
  assert.deepEqual(roleNames(orgManager.parentSessionId), ["OrgManager"]);
  assert.deepEqual(roleNames(orgManager.sessionId), [
    "OrgBuilder",
    "OrgChecker",
    "OrgGuard",
  ]);
  const builderComplete = events.find(
    (event) =>
      event.sessionId === orgBuilder.sessionId &&
      event.type === "run.completed",
  );
  const checkerStart = events.find(
    (event) =>
      event.sessionId === orgChecker.sessionId && event.type === "run.started",
  );
  const guardStart = events.find(
    (event) =>
      event.sessionId === orgGuard.sessionId && event.type === "run.started",
  );
  const guardEnd = events.find(
    (event) =>
      event.sessionId === orgGuard.sessionId &&
      ["run.completed", "run.failed"].includes(event.type),
  );
  assert(
    builderComplete &&
      guardStart &&
      guardEnd &&
      checkerStart &&
      Date.parse(builderComplete.time) <= Date.parse(guardStart.time) &&
      Date.parse(guardEnd.time) <= Date.parse(checkerStart.time),
    "Manager waits for each distinct worker to settle before delegating to the next one",
  );
  const terminal = verificationRuns(events).find(
    (result) => result.sessionId === orgChecker.sessionId,
  );
  assert.deepEqual(
    { stdout: terminal?.stdout, exitCode: terminal?.exitCode },
    { stdout: output, exitCode: 0 },
  );
  const deniedCalls = new Set(
    events
      .filter((event) => event.sessionId === orgGuard.sessionId)
      .flatMap((event) => {
        if (event.type === "tool.started") return [event.payload.call];
        if (event.type === "run.step.saved")
          return event.payload.messages.flatMap(
            (message) => message.toolCalls ?? [],
          );
        return [];
      })
      .filter((call) => call?.input?.command === "node reject.cjs")
      .map((call) => call.id),
  );
  assert.equal(
    deniedCalls.size,
    1,
    "Guard requested the rejected command exactly once",
  );
  const rejected = events
    .filter((event) => event.sessionId === orgGuard.sessionId)
    .map(toolResult)
    .find((result) => result?.reason === "user_rejected");
  assert.equal(rejected?.error, "PERMISSION_DENIED");
  assert.equal(rejected?.retryable, false);
  assert(
    !events.some((event) => {
      const result = toolResult(event);
      return (
        result?.command === "node reject.cjs" &&
        typeof result.exitCode === "number"
      );
    }),
  );
  const final = events.find(
    (event) =>
      event.sessionId === orgManager.parentSessionId &&
      event.type === "run.completed",
  )?.payload.message?.content;
  assert.match(final ?? "", /triage\.csv/);
  assert(
    final.includes(output),
    `Actual coordinator report must quote verifier evidence: ${final}`,
  );
  if (await back.isVisible()) await back.click();
  await screenshot("07-organization-real-delivery-light");
  reports.organization = {
    delivered,
    delegation,
    terminal,
    final,
    denial: {
      sessionId: orgGuard.sessionId,
      code: rejected.error,
      retryable: rejected.retryable,
      markerCreated: false,
    },
  };
}

try {
  console.log(evidence);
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
  await new Promise((listening) => server.listen(0, "127.0.0.1", listening));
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
  app = await _electron.launch({
    args: [bootstrap],
    cwd: root,
    env,
    timeout: 60_000,
  });
  for (const stream of [app.process().stdout, app.process().stderr])
    stream?.on("data", (chunk) => applicationLogs.push(String(chunk)));
  page = await workbenchPage(app);
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (error) => reports.rendererErrors.push(error.message));
  await setAppearance("light", "en");
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  const connection = await nativeCall("modelOperations", "save", {
    name: "Local release work-bot QA",
    protocol: "openai-chat",
    baseUrl,
    apiKey: "ollama",
    defaultModel: model,
    models: [model],
    enabled: true,
  });
  await nativeCall("modelOperations", "setDefault", {
    selection: { profileId: connection.id, model, reasoningEffort: "none" },
  });
  if (segment !== "organization") await runGroup();
  if (segment !== "group") await runOrganization();
  assert.deepEqual(reports.rendererErrors, []);
  reports.passed = true;
} catch (error) {
  reports.error = error.stack;
  await screenshot("failure").catch(() => {});
  if (agentSettings && !agentSettings.isClosed())
    await screenshot("failure-settings", agentSettings).catch(() => {});
  throw error;
} finally {
  await app?.close().catch(() => {});
  server.closeAllConnections();
  server.close();
  await writeFile(
    join(evidence, "report.json"),
    `${JSON.stringify(reports, null, 2)}\n`,
  );
  await writeFile(join(evidence, "application.log"), applicationLogs.join(""));
}
