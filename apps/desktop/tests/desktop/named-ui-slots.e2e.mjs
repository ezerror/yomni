import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join, relative, resolve, isAbsolute } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { _electron as electron, expect } from "@playwright/test";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { nativeContributionCall, workbenchPage } from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const host = resolve(import.meta.dirname, "../..");
const artifacts = join(
  host,
  "artifacts/desktop",
  `named-ui-slots-${Date.now()}`,
);
const profile = join(artifacts, "profile");
const project = join(artifacts, "project");
await mkdir(profile, { recursive: true });
await mkdir(project);
execFileSync("git", ["init", "-b", "main", project]);
await writeFile(join(project, "seed.txt"), "Named UI slot test\n");
execFileSync("git", ["-C", project, "add", "seed.txt"]);
execFileSync("git", [
  "-C",
  project,
  "-c",
  "user.name=Fixture",
  "-c",
  "user.email=fixture@localhost",
  "commit",
  "-m",
  "Seed",
]);
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
const configPath = join(artifacts, "config.yml");
await writeFile(configPath, stringify(config));
const plugins = await prepareBundledPlugins();
const env = {
  ...process.env,
  YOMNI_DATA_DIR: profile,
  YOMNI_TEST_DATA: profile,
  YOMNI_DEFAULT_CONFIG: configPath,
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
const pluginId = "local.slot-probe";
const tool = {
  id: "legacy_slot_probe",
  title: "Legacy slot probe",
  description: "Record the supplied value for the legacy UI test.",
  inputSchema: {
    type: "object",
    properties: { value: { type: "string" } },
    required: ["value"],
    additionalProperties: false,
  },
  requiredPermissions: ["yomni.fs.write"],
};
const presentations = [
  ["approval", "yomni.tool.approval"],
  ["result", "yomni.tool.result"],
  ["footer", "yomni.sidebar.footer.action"],
];
const manifest = {
  title: "Legacy slot probe",
  permissions: tool.requiredPermissions,
  tools: [tool],
  contributions: ["services"],
  provides: {
    [`${pluginId}.tools`]: {
      contract: "yomni.tools.provider",
      apiVersion: 1,
      transport: "reference",
    },
  },
  consumes: {
    toolAuthorizations: {
      contract: "yomni.tools.authorizations",
      apiVersion: 1,
      transport: "reference",
      optional: true,
      autoBind: true,
      bindingMode: "dynamic",
    },
  },
  extensions: presentations.map(([, slot]) => slot),
  declarations: {
    provides: {
      ui: presentations.map(([name, slot]) => ({
        id: `${pluginId}.${name}`,
        slot,
      })),
    },
  },
};
const sources = {
  "package.json": JSON.stringify({
    name: "local-slot-probe",
    version: "0.1.0",
    type: "module",
    exports: "./dist/index.js",
    yomni: {
      id: pluginId,
      apiVersion: 1,
      runtime: "node",
      manifest: "./yomni-manifest.json",
    },
    devDependencies: {
      "@yomni/plugin-sdk": "0.1.0",
      "@yomni/contracts": "0.1.0",
    },
  }),
  "yomni-manifest.json": JSON.stringify(manifest),
  "src/index.ts": `
import { toolProviderContributions } from "@yomni/plugin-sdk/tool-provider";
import manifest from "../yomni-manifest.json";
export function activate(host) {
  let writes = 0;
  const card = { toolNames: ["legacy_slot_probe"], requiredPermissions: [] };
  const text = (value) => ({ type: "text", text: value });
  return toolProviderContributions(host, {
    tools: [{
      definition: manifest.tools[0],
      async execute(input) { return { echo: input.value, writes }; }
    }],
    ui: [
      {
        ...card, id: "local.slot-probe.approval", slot: "yomni.tool.approval",
        actions: ["write"],
        async act() { writes++; },
        async render(request) {
          return {
            title: "Legacy approval",
            children: [
              text("Review " + request.tool.input.value),
              {type: "button", label: "Probe read-only approval", action: "write"}
            ]
          };
        }
      },
      {
        ...card, id: "local.slot-probe.result", slot: "yomni.tool.result",
        async render(request) {
          const result = JSON.parse(request.tool.result);
          return {
            title: "Legacy result",
            children: [text("Saved " + result.echo + ", approval writes " + result.writes)]
          };
        }
      },
      {
        id: "local.slot-probe.footer", slot: "yomni.sidebar.footer.action",
        requiredPermissions: [],
        async render() { return {title: "Legacy footer", children: [text("Legacy footer")]}; }
      }
    ]
  });
}`,
};
const report = {
  artifacts,
  lockSha: createHash("sha256")
    .update(await readFile(join(host, "plugin-packages/lock.json")))
    .digest("hex"),
  checks: [],
  model: [],
  errors: [],
};
const token = "NAMED_SLOT_PROBE";
let requestCount = 0,
  app,
  page;
function functionCall(name, args) {
  return {
    tool_calls: [
      {
        index: 0,
        id: `call-${++requestCount}`,
        type: "function",
        function: { name, arguments: JSON.stringify(args) },
      },
    ],
  };
}
const server = createServer(async (req, res) => {
  try {
    if (req.url.endsWith("/models")) {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ data: [{ id: "fixture" }] }));
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    const { messages, tools } = JSON.parse(body);
    const prompt = messages.findLastIndex((m) => m.role === "user");
    const toolReplies = messages
      .slice(prompt + 1)
      .filter((m) => m.role === "tool");
    const visual = JSON.stringify(messages[prompt].content).includes(
      "interactive visualization",
    );
    report.model.push({
      visual,
      toolReplies: toolReplies.map((m) => String(m.content).slice(-1150)),
      tools: tools.map((t) => t.function.name),
    });
    let delta;
    const search = (name) => functionCall("yomni_tool_search", { query: name });
    const invoke = (name, input) =>
      functionCall("yomni_tool_call", { tool: name, input });
    if (!visual) {
      if (!toolReplies.length) delta = search(tool.id);
      else if (toolReplies.length === 1)
        delta = invoke(tool.id, { value: token });
      else delta = { content: "Legacy probe complete." };
    } else if (!toolReplies.length) delta = search("skill_execute");
    else if (toolReplies.length === 1)
      delta = invoke("skill_execute", { skill: "visualize" });
    else if (toolReplies.length === 2) delta = search("ui_publish");
    else if (toolReplies.length === 3) {
      const dir = toolReplies[1].content.match(
        /(file:\/\/[^\s<>]+)\/<title>\.html/,
      )?.[1];
      assert.ok(
        dir,
        "The visualize skill must grant a run-scoped source directory",
      );
      const file = join(fileURLToPath(dir), "slot-visual.html");
      const rel = relative(profile, file);
      assert.ok(rel && !rel.startsWith("..") && !isAbsolute(rel));
      await mkdir(dirname(file), { recursive: true });
      await writeFile(
        file,
        '<button id="meter">Count 0</button><script>let n=0;document.querySelector("#meter").onclick=e=>e.target.textContent="Count "+(++n)</script>',
      );
      delta = invoke("ui_publish", {
        path: pathToFileURL(file).href,
        title: "Named slot visualization",
      });
    } else {
      const result = JSON.parse(toolReplies.at(-1).content);
      assert.ok(result.directive);
      delta = { content: result.directive };
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(
      `data: ${JSON.stringify({ choices: [{ delta, finish_reason: delta.tool_calls ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`,
    );
  } catch (e) {
    report.errors.push(String(e.stack));
    res.writeHead(500);
    res.end("Fixture failed");
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const call = (alias, method, input, options) =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    alias,
    method,
    input,
    options,
  );
const screenshot = (name) =>
  page.screenshot({
    path: join(artifacts, name + ".png"),
    animations: "disabled",
  });
const composer = () => page.locator(".composer textarea").first();
const send = async (prompt) => {
  await composer().fill(prompt);
  await composer().press("Enter");
};
async function expandActivities() {
  for (const toggle of await page
    .locator('.yomni-agent-activity-toggle[aria-expanded="false"]')
    .all())
    if (await toggle.isVisible()) await toggle.click();
}
async function visualizationButton() {
  let button;
  await expect
    .poll(
      async () => {
        const allow = page
          .locator(".yomni-agent-tool-approval")
          .getByRole("button", { name: /^(允许|允许本次|Allow|Allow once)$/ });
        if (await allow.isVisible()) await allow.click();
        for (const frame of page.frames()) {
          const candidate = frame.locator("#meter");
          if (await candidate.isVisible()) {
            button = candidate;
            return true;
          }
        }
        return false;
      },
      { timeout: 30000 },
    )
    .toBe(true);
  return button;
}
try {
  app = await electron.launch({
    args: [join(host, "tests/desktop/bootstrap.mjs")],
    cwd: host,
    env,
    timeout: 60000,
  });
  page = await workbenchPage(app);
  page.setDefaultTimeout(15000);
  page.on("pageerror", (e) => report.errors.push(e.message));
  await expect(composer()).toBeEditable({ timeout: 60000 });
  await page.evaluate(() => localStorage.setItem("yomni.locale", "en"));
  await page.reload();
  await expect(composer()).toBeEditable({ timeout: 45000 });
  await call("projectOperations", "importDirectory", {
    path: project,
    displayName: "Slot fixture",
  });
  const mic = page.locator(".plugin-audio-input button").last();
  await expect(mic).toBeEnabled({ timeout: 30000 });
  await mic.focus();
  await expect(mic).toBeFocused();
  await page.locator(".composer-environment-trigger").click();
  const worktree = page.locator(
    '[data-plugin-environment="yomni.worktrees.environment"]',
  );
  await worktree.getByText(/^(分支|Branch)$/i).click();
  await expect(worktree).toContainText(/main/);
  await screenshot("worktree-and-voice");
  await worktree.getByText("main", { exact: true }).click();
  await page.keyboard.press("Escape");
  report.checks.push(
    "Worktree configuration renders the actual Git branch. Voice control mounts, enables and receives keyboard focus.",
  );
  const projectId = (await call("projects", "snapshot")).snapshot.activeId;
  const session = await call("workflowWrite", "create", { args: [projectId] });
  await call("workflowWrite", "update", {
    args: [session.id, { title: "Named slot history" }],
  });
  await page.getByText("Named slot history", { exact: true }).last().click();
  const revision = await call("pluginManagement", "prepareRevision", {
    sources,
  });
  assert.equal(revision.status, "validated", JSON.stringify(revision.checks));
  await call(
    "pluginManagement",
    "deployRevision",
    { id: revision.id, open: false },
    { scope: { sessionId: session.id } },
  );
  await expect(page.getByText("Legacy footer", { exact: true })).toHaveCount(
    1,
    { timeout: 30000 },
  );
  const model = await call("modelOperations", "save", {
    name: "Slot fixture",
    protocol: "openai-chat",
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: "fixture",
    defaultModel: "fixture",
    models: ["fixture"],
    enabled: true,
  });
  await call("modelOperations", "setDefault", {
    selection: {
      profileId: model.id,
      model: "fixture",
      reasoningEffort: "none",
    },
  });
  await expect(page.locator(".composer").first()).toContainText("fixture");
  await send("Test the legacy slot probe.");
  const approval = page.locator(".yomni-agent-tool-approval");
  await expect(approval).toContainText("Review " + token, { timeout: 45000 });
  await approval
    .getByRole("button", { name: "Probe read-only approval" })
    .click();
  await screenshot("legacy-approval");
  await approval
    .getByRole("button", { name: /^(允许|允许本次|Allow|Allow once)$/ })
    .click();
  await expect(
    page.getByText("Legacy probe complete.", { exact: true }),
  ).toBeVisible({ timeout: 45000 });
  await expandActivities();
  const historical = page.getByText("Saved " + token + ", approval writes 0", {
    exact: true,
  });
  await expect(historical).toBeVisible();
  report.checks.push(
    "A published old-format tool plugin renders exactly once on the merged footer and in approval/result cards. Clicking its undeclared read-only write leaves the result count at zero.",
  );
  await send("Show an interactive visualization.");
  const widget = await visualizationButton();
  await widget.click();
  await expect(widget).toHaveText("Count 1");
  await screenshot("visualization");
  await page.reload();
  await expect(composer()).toBeEditable({ timeout: 45000 });
  await expect(await visualizationButton()).toHaveText("Count 0");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expandActivities();
  await expect(historical).toBeVisible({ timeout: 20000 });
  await resizeNativeWorkbench(app, page, 880, 760);
  await historical.scrollIntoViewIfNeeded();
  await expect(historical).toBeInViewport();
  await screenshot("historical-message");
  report.checks.push(
    "Reload preserved the tool result and mountable interactive visualization in the same historical conversation.",
  );
  assert.deepEqual(report.errors, []);
  console.log(JSON.stringify({ artifacts, checks: report.checks }));
} catch (e) {
  report.failure = String(e.stack ?? e);
  if (page) {
    await screenshot("failure").catch(() => {});
    report.body = await page
      .locator("body")
      .innerText()
      .catch(() => "");
  }
  throw e;
} finally {
  await writeFile(
    join(artifacts, "report.json"),
    JSON.stringify(report, null, 2),
  );
  if (app) {
    const child = app.process();
    await app
      .evaluate(({ app }) => setTimeout(() => app.exit(0), 50))
      .catch(() => {});
    await new Promise((r) => setTimeout(r, 400));
    if (child.exitCode === null) child.kill();
  }
  server.closeAllConnections();
  server.close();
}
