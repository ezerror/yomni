import assert from "node:assert/strict";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect } from "@playwright/test";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { nativeContributionCall, workbenchPage } from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

// Explicit opt-in: this spends real model quota and never substitutes model responses.
assert.equal(
  process.env.YOMNI_REAL_MODEL_ACCEPTANCE,
  "1",
  "Opt in with YOMNI_REAL_MODEL_ACCEPTANCE=1",
);
const host = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const artifacts = join(
  host,
  "artifacts/desktop",
  `plugin-creator-real-${Date.now()}`,
);
await mkdir(artifacts, { recursive: true });
const resuming = !!process.env.YOMNI_REAL_MODEL_REUSE_PROFILE;
const validateOnly = process.env.YOMNI_REAL_MODEL_VALIDATE_ONLY === "1";
const runtime = process.env.YOMNI_REAL_MODEL_RUNTIME ?? "frontend";
assert.ok(
  ["frontend", "node"].includes(runtime),
  "Choose frontend or node acceptance runtime",
);
if (validateOnly)
  assert.ok(
    resuming,
    "Validation needs the real model's existing isolated profile",
  );
const profile = resuming
  ? resolve(process.env.YOMNI_REAL_MODEL_REUSE_PROFILE)
  : join(artifacts, "profile");
const modelRoot = join(profile, "data/plugins/storage/yomni.models");
await mkdir(modelRoot, { recursive: true });
const profilesPath =
  process.env.YOMNI_REAL_MODEL_PROFILES_PATH ??
  join(homedir(), ".yomni/data/plugins/storage/yomni.models/profiles.json");
const profiles = JSON.parse(await readFile(profilesPath, "utf8"));
const selected = profiles.find(
  (item) =>
    item.enabled &&
    item.purpose !== "embedding" &&
    item.encryptedApiKey &&
    (!process.env.YOMNI_REAL_MODEL_PROFILE_ID ||
      item.id === process.env.YOMNI_REAL_MODEL_PROFILE_ID),
);
assert.ok(selected, "Configure an enabled real API profile first");
// Only the selected encrypted configuration enters this isolated profile. No secret is logged.
if (!resuming)
  await writeFile(join(modelRoot, "profiles.json"), JSON.stringify([selected]));
// Chromium's AES key is itself protected by the OS and belongs to Local State.
// Preserve only that encrypted key so safeStorage can read the copied profile on this machine.
const statePath =
  process.env.YOMNI_REAL_MODEL_LOCAL_STATE ??
  join(homedir(), ".yomni/runtime/electron/Local State");
const { os_crypt } = JSON.parse(await readFile(statePath, "utf8"));
assert.ok(
  os_crypt,
  "The saved model's OS encrypted storage key is unavailable",
);
await mkdir(join(profile, "runtime/electron"), { recursive: true });
if (!resuming)
  await writeFile(
    join(profile, "runtime/electron/Local State"),
    JSON.stringify({ os_crypt }),
  );
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
const configFile = join(artifacts, "isolated.yml");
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
for (const name of [
  "ELECTRON_RUN_AS_NODE",
  "YOMNI_CONFIG",
  "YOMNI_DEV_BRIDGE_DIR",
])
  delete env[name];
const report = {
  artifacts,
  model: {
    provider: selected.name,
    model: selected.models[0],
    endpointHost: new URL(selected.baseUrl).host,
  },
  checks: [],
  screenshots: [],
  errors: [],
  progress: [],
};
let app, page, nativePid, sessionId, guest;
const call = (alias, method, input = {}, options) =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    alias,
    method,
    input,
    options,
  );
async function capture(name, guest) {
  const file = join(artifacts, `${name}.png`);
  await page.waitForTimeout(400);
  if (guest) {
    const png = await Promise.race([
      app.evaluate(
        async ({ webContents }, id) =>
          (await webContents.fromId(id).capturePage())
            .toPNG()
            .toString("base64"),
        guest,
      ),
      new Promise((_, reject) =>
        setTimeout(
          () =>
            reject(
              new Error(
                `Panel capture timed out: ${name}; check navigation and panel visibility`,
              ),
            ),
          10000,
        ),
      ),
    ]);
    await writeFile(file, Buffer.from(png, "base64"));
  } else await page.screenshot({ path: file, animations: "disabled" });
  report.screenshots.push(file);
}
const prompt = `Create and directly install a Yomni plugin named Project Lens, ID local.project-lens. Use ${runtime} runtime with a panel. This is an isolated acceptance run with only synthetic test projects.
Start with the bundled quick reference and use the complete project-panel-${runtime}.json source-map example as your baseline. Keep its functional/lifecycle implementation and adapt the package/plugin/UI IDs together. ${runtime === "node" ? "Keep the project_lens_summary backend tool, discover and actually invoke that tool after installation, and check its real project names/revision." : ""}
Read the yomni-plugin-development skill and query plugin_develop reference as needed for live project services, exact data/event types, permissions, UI slots and examples. Do not read repository source or private storage to discover APIs. Do not use filesystem tools to implement the plugin; submit the complete source map through plugin_develop install.
The panel must list the actual projects, let the user select a project and edit its name, and save through the public project operations service. Subscribe to actual project changes and update automatically when another client renames or adds a project. Establish the subscription before the initial snapshot and avoid applying an older revision. Clean up channels/listeners on page close and context changes. Declare exactly the read/write permissions and service aliases used. No network or filesystem permissions in the generated plugin.
Use a polished compact desktop layout: one title, a project list and a small inline editor, coherent outlined icons, host font/theme colors, clear saving/error/connection states, English with Chinese translations following the host. No decorative gradients, explanatory subtitles, internal IDs/paths, fake live data or focus rings. Keep controls usable in a 360px panel. Use the current template as the baseline and read any needed frontend UI guidance.
For this acceptance flow use #project-list for the list, data-project-id on a selectable project row, #project-name for the name input, #save-project for its Save button and #connection-state for connection status. Keep the current input value stable while typing; update it when selecting another project. Finish by installing and enabling the plugin and opening its panel, then summarize. Do not stop at source code or manual installation instructions.`;
try {
  app = await electron.launch({
    args: [join(host, "tests/desktop/bootstrap.mjs")],
    cwd: host,
    env,
    timeout: 60000,
  });
  nativePid = await app.evaluate(() => process.pid);
  app
    .process()
    .stderr.on(
      "data",
      (chunk) => void appendFile(join(artifacts, "stderr.log"), chunk),
    );
  page = await workbenchPage(app);
  page.setDefaultTimeout(30000);
  page.on("pageerror", (error) => report.errors.push(error.message));
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 60000,
  });
  await page.evaluate(() => localStorage.setItem("yomni.locale", "en"));
  await page.reload();
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 45000,
  });
  await resizeNativeWorkbench(app, page, 1240, 900);
  await app.evaluate(({ dialog }) => {
    globalThis.originalRealCreatorDialog = dialog.showMessageBox;
    dialog.showMessageBox = async (options) =>
      options.message?.includes("Default Agent")
        ? { response: 1, checkboxChecked: false }
        : globalThis.originalRealCreatorDialog(options);
  });
  const ticket = await call("pluginManagement", "prepareEnable", {
    id: "yomni.default-agent",
    enabled: true,
  });
  await call("pluginManagement", "setEnabled", {
    id: "yomni.default-agent",
    enabled: true,
    token: ticket.token,
  });
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = globalThis.originalRealCreatorDialog;
  });
  await call("modelOperations", "setDefault", {
    selection: {
      profileId: selected.id,
      model: selected.models[0],
      reasoningEffort: "none",
    },
  });
  await call("toolsManagement", "setApprovalMode", { mode: "full" });
  await call("appearance", "setMode", { mode: "light" });
  for (const name of resuming ? [] : ["Harbor", "Field notes"]) {
    const path = join(artifacts, "workspaces", name);
    await mkdir(path, { recursive: true });
    await call("projectOperations", "importDirectory", {
      path,
      displayName: name,
    });
  }
  const fixture = await call("projects", "snapshot");
  const harborFixture = fixture.snapshot.items.find((item) =>
    /[\\/]Harbor$/.test(item.path),
  );
  assert.ok(harborFixture, "The synthetic Harbor fixture is unavailable");
  if (harborFixture.name !== "Harbor")
    await call(
      "projectOperations",
      "rename",
      { id: harborFixture.id, name: "Harbor" },
      { scope: { projectId: harborFixture.id } },
    );
  const initial = await call("projects", "snapshot");
  assert.ok(initial.snapshot.items.length >= 2);
  if (
    !(await page
      .locator(".composer-mode-chip")
      .filter({ hasText: "Create plugin" })
      .count())
  ) {
    await page.locator(".composer-utility-menu summary").click();
    await page
      .getByRole("button", { name: /Create plugin/ })
      .last()
      .click();
  }
  await capture("creator-before-real-run");
  const before = await call("workflowQuery", "catalog", { args: [] });
  const beforeRun = before[0]
    ? (await call("workflowQuery", "get", { args: [before[0].id] }))?.run?.runId
    : undefined;
  const feedback = process.env.YOMNI_REAL_MODEL_FEEDBACK_PATH
    ? await readFile(process.env.YOMNI_REAL_MODEL_FEEDBACK_PATH, "utf8")
    : "";
  const continuation = resuming
    ? `Continue Project Lens in this conversation. Read the current revision and keep the working implementation. Apply the following real acceptance feedback using current bundled references, then install and open the corrected revision. Do not install a placeholder.\n${feedback}\n\n`
    : "";
  if (!validateOnly) {
    await page.locator(".composer textarea").fill(continuation + prompt);
    await page.locator(".composer textarea").press("Enter");
  }
  let installed = validateOnly
    ? (await call("pluginCatalog", "list")).plugins.find(
        (item) =>
          item.manifest.id === "local.project-lens" &&
          item.enabled &&
          item.state === "active",
      )
    : undefined;
  let completed = validateOnly;
  if (validateOnly) {
    sessionId = before[0]?.id;
    assert.ok(installed, "The real model's generated plugin is unavailable");
    report.deployment = await call(
      "pluginManagement",
      "deployRevision",
      { id: installed.revisionId, open: true },
      { scope: { sessionId } },
    );
    assert.equal(report.deployment.opened, true);
    report.checks.push(
      "Reopened the real model's unchanged installed revision through ordinary deployment, including a restored panel tab",
    );
  }
  const started = Date.now();
  let lastCount = -1;
  while (!validateOnly && Date.now() - started < 12 * 60 * 1000) {
    const conversations = await call("workflowQuery", "catalog", { args: [] });
    sessionId ??= conversations[0]?.id;
    if (sessionId) {
      const snapshot = await call("workflowQuery", "get", {
        args: [sessionId],
      });
      const messages = snapshot?.messages ?? [];
      // Evidence keeps public tool inputs/results, never hidden model reasoning.
      const safe = {
        ...snapshot,
        messages: messages.map(({ thinking, ...message }) => message),
      };
      if (safe.run) {
        const { thinking, ...run } = safe.run;
        safe.run = run;
      }
      await writeFile(
        join(artifacts, "conversation.json"),
        JSON.stringify(safe, null, 2),
      );
      if (
        snapshot?.run?.status === "failed" &&
        snapshot.run.runId !== beforeRun
      )
        throw new Error(snapshot.run.error ?? "Real model run failed");
      if (messages.length !== lastCount) {
        lastCount = messages.length;
        const progress = {
          elapsed: Math.round((Date.now() - started) / 1000),
          messages: messages.length,
          lastRole: messages.at(-1)?.role,
          runStatus: snapshot?.run?.status,
        };
        report.progress.push(progress);
        console.log(JSON.stringify(progress));
      }
    }
    installed = (await call("pluginCatalog", "list")).plugins.find(
      (item) =>
        item.manifest.id === "local.project-lens" &&
        item.enabled &&
        item.state === "active",
    );
    if (installed && sessionId) {
      const latest = await call("workflowQuery", "get", { args: [sessionId] });
      if (
        latest?.run?.status === "completed" &&
        latest.run.runId !== beforeRun
      ) {
        completed = true;
        break;
      }
    }
    await page.waitForTimeout(3000);
  }
  assert.ok(
    installed,
    "Real model did not complete installation within the acceptance budget",
  );
  assert.ok(completed, "The real model did not finish its generation turn");
  const finalSnapshot = await call("workflowQuery", "get", {
    args: [sessionId],
  });
  const safeSnapshot = {
    ...finalSnapshot,
    messages: finalSnapshot.messages.map(({ thinking, ...message }) => message),
  };
  if (safeSnapshot.run) {
    const { thinking, ...run } = safeSnapshot.run;
    safeSnapshot.run = run;
  }
  await writeFile(
    join(artifacts, "conversation.json"),
    JSON.stringify(safeSnapshot, null, 2),
  );
  report.checks.push(
    "Real saved API model generated, compiled, installed and activated local.project-lens through the ordinary conversation tool flow",
  );
  const source = await call("pluginManagement", "readRevision", {
    id: installed.revisionId,
  });
  await writeFile(
    join(artifacts, "generated-revision.json"),
    JSON.stringify(source, null, 2),
  );
  await expect
    .poll(
      async () =>
        (guest = await app.evaluate(async ({ webContents }) => {
          for (const item of webContents.getAllWebContents()) {
            if (item.isDestroyed()) continue;
            if (
              await item
                .executeJavaScript("!!document.querySelector('#project-list')")
                .catch(() => false)
            )
              return item.id;
          }
        })),
      { timeout: 45000 },
    )
    .toBeTruthy();
  await capture("project-lens-initial", guest);
  const evaluate = (code) =>
    app.evaluate(
      ({ webContents }, { id, code }) =>
        webContents.fromId(id).executeJavaScript(code),
      { id: guest, code },
    );
  await expect
    .poll(
      () => evaluate('document.querySelector("#project-list")?.textContent'),
      { timeout: 30000 },
    )
    .toContain("Harbor");
  const harbor = initial.snapshot.items.find((item) => item.name === "Harbor");
  await evaluate(
    `document.querySelector('[data-project-id="${harbor.id}"]').click()`,
  );
  await expect
    .poll(() => evaluate('document.querySelector("#project-name")?.value'))
    .toBe("Harbor");
  await evaluate(
    `{const input=document.querySelector('#project-name');input.value='Harbor revised';input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));document.querySelector('#save-project').click();}`,
  );
  await expect
    .poll(
      async () =>
        (await call("projects", "snapshot")).snapshot.items.find(
          (item) => item.id === harbor.id,
        )?.name,
    )
    .toBe("Harbor revised");
  report.checks.push(
    "Panel read real test projects and saved a project rename through the public owner service",
  );
  console.log("Verified panel project read and write");
  await call("projectOperations", "rename", {
    id: harbor.id,
    name: "Harbor external update",
  });
  await expect
    .poll(() =>
      evaluate('document.querySelector("#project-list")?.textContent'),
    )
    .toContain("Harbor external update");
  const extraName = `Studio ${initial.snapshot.items.filter((item) => item.name.startsWith("Studio")).length + 1}`;
  const extra = join(artifacts, "workspaces", extraName);
  await mkdir(extra, { recursive: true });
  await call("projectOperations", "importDirectory", {
    path: extra,
    displayName: extraName,
  });
  await expect
    .poll(() =>
      evaluate('document.querySelector("#project-list")?.textContent'),
    )
    .toContain(extraName);
  report.checks.push(
    "Independent project rename and project creation appeared in the panel without refresh",
  );
  console.log("Verified external rename and creation subscriptions");
  // Import selects the new project. Return using ordinary navigation before capturing
  // a native page: hidden WebContentsViews do not produce capturePage frames.
  await page.getByText(finalSnapshot.title, { exact: true }).last().click();
  await capture("project-lens-light", guest);
  await call("appearance", "setMode", { mode: "dark" });
  await capture("project-lens-dark", guest);
  await resizeNativeWorkbench(app, page, 800, 850);
  await page
    .getByRole("button", { name: "Toggle sidebar panel", exact: true })
    .click();
  const maximize = page.getByRole("button", {
    name: "Maximize panel group",
    exact: true,
  });
  if (await maximize.isVisible()) await maximize.click();
  await resizeNativeWorkbench(app, page, 600, 850);
  await capture("project-lens-dark-narrow", guest);
  await capture("workspace-dark-narrow");
  report.panel = await evaluate(
    `({title:document.title,connection:document.querySelector('#connection-state')?.textContent,overflow:document.documentElement.scrollWidth>innerWidth,width:innerWidth})`,
  );
  assert.equal(report.panel.overflow, false);
  const evidence = JSON.parse(
    await readFile(join(artifacts, "conversation.json"), "utf8"),
  );
  const calls = evidence.messages.flatMap((message) => message.toolCalls ?? []);
  report.toolCalls = calls.map((call) => ({
    name: call.name,
    input: call.input?.sources
      ? { action: call.input.action, files: Object.keys(call.input.sources) }
      : call.input,
    state: call.state,
  }));
  const trace = JSON.stringify(evidence.messages);
  assert.match(trace, /plugin_develop/);
  assert.match(trace, /reference/);
  assert.match(trace, /yomni\.projects\.catalog/);
  assert.ok(
    calls.some(
      (call) =>
        (call.name === "plugin_develop" &&
          call.input?.action === "reference" &&
          call.input?.id === "guides/quick-reference.md") ||
        (call.name === "skill_resource_read" &&
          call.input?.path === "guides/quick-reference.md"),
    ),
    "Model must actually read the bundled quick reference",
  );
  assert.ok(
    calls.some(
      (call) =>
        call.name === "plugin_develop" &&
        call.input?.action === "reference" &&
        call.input?.id === `examples/project-panel-${runtime}.json`,
    ),
    "Model must actually read the complete example",
  );
  report.checks.push(
    "Model queried bundled references and live project APIs before installation; generated source and public tool trace retained",
  );
  if (runtime === "node") {
    const summaries = calls.filter(
      (call) => call.name === "project_lens_summary",
    );
    const result = summaries
      .map((summary) => {
        const reply = evidence.messages.find(
          (message) =>
            message.role === "tool" && message.toolCallId === summary.id,
        );
        return JSON.parse(reply?.content ?? "null");
      })
      .find(
        (value) =>
          typeof value?.revision === "number" &&
          Array.isArray(value.projects) &&
          value.projects.some((project) => project.name === "Harbor"),
      );
    assert.ok(
      result,
      "Model must successfully invoke the installed backend tool with real project data",
    );
    report.checks.push(
      "Model discovered and invoked the installed Node tool, receiving the actual project names and catalog revision",
    );
  }
  assert.deepEqual(report.errors, []);
  console.log(
    JSON.stringify(
      {
        artifacts,
        model: report.model,
        checks: report.checks,
        panel: report.panel,
        errors: report.errors,
      },
      null,
      2,
    ),
  );
} catch (error) {
  report.failure = String(error.stack ?? error);
  if (guest) await capture("failure-panel", guest).catch(() => {});
  if (page) await capture("failure").catch(() => {});
  throw error;
} finally {
  await writeFile(
    join(artifacts, "report.json"),
    JSON.stringify(report, null, 2),
  );
  if (app) {
    const child = app.process();
    await app
      .evaluate(({ app }) => setTimeout(() => app.exit(0), 100))
      .catch(() => {});
    await new Promise((done) => setTimeout(done, 500));
    if (nativePid) {
      try {
        process.kill(nativePid);
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
    }
    if (child.exitCode === null) child.kill();
  }
}
