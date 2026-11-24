import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile, appendFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect } from "@playwright/test";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { nativeContributionCall, workbenchPage } from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const host = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const artifacts = join(
  host,
  "artifacts/desktop",
  `plugin-creator-${Date.now()}`,
);
const profile = join(artifacts, "profile");
await mkdir(profile, { recursive: true });
const report = {
  artifacts,
  checks: [],
  screenshots: [],
  errors: [],
  requests: [],
};
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
const configFile = join(artifacts, "fixture.yml");
await writeFile(configFile, stringify(config));

const server = createServer(async (req, res) => {
  if (req.url?.endsWith("/models")) {
    res.end(JSON.stringify({ data: [{ id: "creator-fixture" }] }));
    return;
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const input = JSON.parse(Buffer.concat(chunks).toString());
  const names = (input.tools ?? []).map((tool) => tool.function.name);
  const kind = input.messages
    .filter((message) => message.role === "user")
    .at(-1)
    ?.content.includes("ordinary")
    ? "node"
    : "frontend";
  const toolMessages = input.messages.filter(
    (message) => message.role === "tool",
  );
  report.requests.push({ kind, names, messages: input.messages });
  await writeFile(
    join(artifacts, "requests.json"),
    JSON.stringify(report.requests, null, 2),
  );
  const send = (value) => res.write(`data: ${JSON.stringify(value)}\n\n`);
  res.writeHead(200, { "content-type": "text/event-stream" });
  if (!names.length) {
    send({
      choices: [
        {
          index: 0,
          delta: { content: "Counter plugin" },
          finish_reason: "stop",
        },
      ],
    });
    res.end("data: [DONE]\n\n");
    return;
  }
  // Reference material can list the template files or show example install results.
  const replyTo = (action) =>
    toolMessages.find((message) =>
      message.tool_call_id?.startsWith(`creator-${kind}-${action}-`),
    );
  const templateReply = replyTo("template");
  const installedReply = replyTo("install");
  if (toolMessages.at(-1)?.content.includes('"error"')) {
    send({
      choices: [
        {
          index: 0,
          delta: { content: `CREATOR_ERROR ${toolMessages.at(-1).content}` },
          finish_reason: "stop",
        },
      ],
    });
  } else if (installedReply) {
    send({
      choices: [
        {
          index: 0,
          delta: { content: `CREATOR_${kind}_DONE` },
          finish_reason: "stop",
        },
      ],
    });
  } else {
    let args;
    if (!toolMessages.some((message) => message.content.includes('"versions"')))
      args = { action: "reference" };
    else if (
      !toolMessages.some((message) =>
        message.content.includes(
          "# Read and write data through public services",
        ),
      )
    )
      args = {
        action: "reference",
        section: "guides",
        id: "guides/data-and-services.md",
      };
    else if (
      !toolMessages.some(
        (message) =>
          message.content.includes('"section": "services"') ||
          message.content.includes('"section":"services"'),
      )
    )
      args = { action: "reference", section: "services", query: "projects" };
    else if (
      !toolMessages.some(
        (message) =>
          message.content.includes('"id": "types/contracts/plugin-ui"') ||
          message.content.includes('"id":"types/contracts/plugin-ui"'),
      )
    )
      args = {
        action: "reference",
        section: "types",
        id: "types/contracts/plugin-ui",
      };
    else if (
      !toolMessages.some((message) =>
        message.content.includes("observeProjects"),
      )
    )
      args = {
        action: "reference",
        section: "examples",
        id: "examples/frontend-projects.ts",
      };
    else if (!templateReply)
      args = {
        action: "template",
        kind,
        id: `local.creator-${kind}`,
        title: kind === "node" ? "Ordinary counter" : "Lightweight counter",
      };
    else {
      let sources = JSON.parse(templateReply.content);
      if (sources.result) sources = sources.result;
      if (sources.value) sources = sources.value;
      assert.ok(sources["package.json"], templateReply.content);
      args = { action: "install", sources };
    }
    const direct = names.includes("plugin_develop");
    assert.ok(
      direct || names.includes("yomni_tool_call"),
      "Plugin development tool must be exposed to the model",
    );
    send({
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              {
                index: 0,
                id: `creator-${kind}-${args.action}-${toolMessages.length}`,
                type: "function",
                function: {
                  name: direct ? "plugin_develop" : "yomni_tool_call",
                  arguments: JSON.stringify(
                    direct ? args : { tool: "plugin_develop", input: args },
                  ),
                },
              },
            ],
          },
          finish_reason: "tool_calls",
        },
      ],
    });
  }
  res.end("data: [DONE]\n\n");
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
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
let app, page, nativePid;
const call = (alias, method, input = {}, options) =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    alias,
    method,
    input,
    options,
  );
async function capture(name, target = page) {
  await target.waitForTimeout(500);
  const path = join(artifacts, `${name}.png`);
  await target.screenshot({ path, animations: "disabled" });
  report.screenshots.push(path);
}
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
  const catalog = await call("pluginCatalog", "list");
  const creator = catalog.plugins.find(
    (item) => item.manifest.id === "yomni.plugin-manager",
  );
  assert.ok(
    creator?.state !== "error",
    JSON.stringify({
      state: creator?.state,
      error: creator?.error,
      issues: creator?.issues,
    }),
  );
  await app.evaluate(({ dialog }) => {
    globalThis.originalCreatorDialog = dialog.showMessageBox;
    dialog.showMessageBox = async (options) =>
      options.message?.includes("Default Agent")
        ? { response: 1, checkboxChecked: false }
        : globalThis.originalCreatorDialog(options);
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
    dialog.showMessageBox = globalThis.originalCreatorDialog;
  });
  const model = await call("modelOperations", "save", {
    name: "Creator local fixture",
    protocol: "openai-chat",
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: "local-only",
    defaultModel: "creator-fixture",
    models: ["creator-fixture"],
    enabled: true,
  });
  await call("modelOperations", "setDefault", {
    selection: {
      profileId: model.id,
      model: "creator-fixture",
      reasoningEffort: "none",
    },
  });
  await call("toolsManagement", "setApprovalMode", { mode: "full" });
  await resizeNativeWorkbench(app, page, 1240, 900);
  await page.locator(".composer-utility-menu summary").click();
  await expect(
    page.getByRole("button", { name: /创作插件|Create plugin/ }).last(),
  ).toBeVisible();
  await capture("creator-menu-light");
  await page
    .getByRole("button", { name: /创作插件|Create plugin/ })
    .last()
    .click();
  await expect(page.locator(".composer-mode-chip")).toContainText(
    /创作插件|Create plugin/,
  );
  await page
    .locator(".composer textarea")
    .fill("Create a lightweight counter plugin");
  await page.locator(".composer textarea").press("Enter");
  await expect(
    page.getByText("CREATOR_frontend_DONE", { exact: false }),
  ).toBeVisible({ timeout: 120000 });
  for (const kind of ["frontend", "node"]) {
    if (kind === "node") {
      await page
        .locator(".app-sidebar-new:not([data-workbench-id])")
        .first()
        .click();
      await page
        .locator(".composer textarea")
        .fill("Create an ordinary counter plugin");
      await page.locator(".composer textarea").press("Enter");
      await expect(
        page.getByText("CREATOR_node_DONE", { exact: false }),
      ).toBeVisible({ timeout: 120000 });
    }
    const current = await call("pluginCatalog", "list");
    const installed = current.plugins.find(
      (item) => item.manifest.id === `local.creator-${kind}`,
    );
    assert.ok(
      installed?.enabled && installed.granted && installed.state === "active",
      JSON.stringify(installed),
    );
    const title = kind === "node" ? "Ordinary counter" : "Lightweight counter";
    let guest;
    await expect
      .poll(async () => {
        guest = await app.evaluate(
          ({ webContents }, title) =>
            webContents
              .getAllWebContents()
              .find((item) => item.getTitle() === title)?.id,
          title,
        );
        return !!guest;
      })
      .toBe(true);
    await app.evaluate(async ({ webContents }, id) => {
      const wc = webContents.fromId(id);
      await wc.executeJavaScript('document.querySelector("button").click()');
    }, guest);
    await expect
      .poll(() =>
        app.evaluate(
          ({ webContents }, id) =>
            webContents
              .fromId(id)
              .executeJavaScript(
                'document.querySelector("output").textContent',
              ),
          guest,
        ),
      )
      .toBe("1");
    const png = await app.evaluate(
      async ({ webContents }, id) =>
        (await webContents.fromId(id).capturePage()).toPNG().toString("base64"),
      guest,
    );
    const guestShot = join(artifacts, `${kind}-panel-light.png`);
    await writeFile(guestShot, Buffer.from(png, "base64"));
    report.screenshots.push(guestShot);
    await capture(`${kind}-installed-light`);
    report.checks.push(
      `${kind}: model template tool, generated source compilation, installation, activation, automatic panel opening and real counter interaction`,
    );
  }
  await call("appearance", "setMode", { mode: "dark" });
  const darkGuest = await app.evaluate(
    ({ webContents }) =>
      webContents
        .getAllWebContents()
        .find((item) => item.getTitle() === "Ordinary counter")?.id,
  );
  await expect
    .poll(() =>
      app.evaluate(
        ({ webContents }, id) =>
          webContents
            .fromId(id)
            .executeJavaScript(
              "getComputedStyle(document.documentElement).colorScheme",
            ),
        darkGuest,
      ),
    )
    .toBe("dark");
  const darkPng = await app.evaluate(
    async ({ webContents }, id) =>
      (await webContents.fromId(id).capturePage()).toPNG().toString("base64"),
    darkGuest,
  );
  const darkShot = join(artifacts, "node-panel-dark.png");
  await writeFile(darkShot, Buffer.from(darkPng, "base64"));
  report.screenshots.push(darkShot);
  await page.evaluate(() => localStorage.setItem("yomni.locale", "en"));
  await page.reload();
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 45000,
  });
  const restoredPlugins = (await call("pluginCatalog", "list")).plugins;
  const restoredSession = (
    await call("workflowQuery", "catalog", { args: [] })
  )[0].id;
  for (const [kind, title] of [
    ["frontend", "Lightweight counter"],
    ["node", "Ordinary counter"],
  ]) {
    const restored = restoredPlugins.find(
      (item) => item.manifest.id === `local.creator-${kind}`,
    );
    assert.ok(
      restored?.enabled && restored.granted && restored.revisionId,
      `${kind} installation survived reload`,
    );
    await call(
      "pluginManagement",
      "deployRevision",
      { id: restored.revisionId, open: true },
      { scope: { sessionId: restoredSession } },
    );
    await expect
      .poll(() =>
        app.evaluate(async ({ webContents }, title) => {
          const page = webContents
            .getAllWebContents()
            .find((item) => item.getTitle() === title);
          return page
            ?.executeJavaScript(
              "document.querySelector('#panel-title')?.textContent",
            )
            .catch(() => undefined);
        }, title),
      )
      .toBe(title);
  }
  assert.equal(
    await page
      .getByRole("button", { name: "Reopen panel", exact: true })
      .count(),
    0,
  );
  report.checks.push(
    "Frontend and Node installations survived reload and their deployed panels reopened without a separate manual resume action",
  );
  await resizeNativeWorkbench(app, page, 800, 850);
  await page.locator(".composer-utility-menu summary").click();
  await expect(
    page.getByRole("button", { name: /Create plugin/ }).last(),
  ).toBeVisible();
  await capture("creator-menu-dark-english-narrow");
  await page
    .getByRole("button", { name: /Create plugin/ })
    .last()
    .focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".composer-mode-chip")).toHaveCount(0);
  report.checks.push(
    "Creator entry, active mode, Chinese/English, theme and narrow native window checked; isolated profile only",
  );
  assert.ok(
    report.requests.some((request) =>
      request.messages.some(
        (message) =>
          message.role === "system" &&
          message.content.includes("The user selected Create plugin mode"),
      ),
    ),
    "Creator mode guidance reaches the model with default tool loading",
  );
  assert.deepEqual(report.errors, []);
  for (const kind of ["frontend", "node"]) {
    const messages = report.requests
      .filter((request) => request.kind === kind)
      .flatMap((request) =>
        request.messages.filter((message) => message.role === "tool"),
      );
    assert.ok(
      messages.some((message) =>
        message.content.includes(
          "# Read and write data through public services",
        ),
      ),
      `${kind}: bundled guide reached the model`,
    );
    assert.ok(
      messages.some((message) =>
        message.content.includes("types/contracts/plugin-ui"),
      ),
      `${kind}: exact public types reached the model`,
    );
    assert.ok(
      messages.some((message) => message.content.includes("observeProjects")),
      `${kind}: shipped subscription example reached the model`,
    );
    assert.ok(
      messages.some((message) =>
        message.content.includes("yomni.projects.catalog"),
      ),
      `${kind}: live service catalog reached the model`,
    );
  }
  report.checks.push(
    "Both model flows queried bundled guides, exact types, live services and subscription examples before generation/installation",
  );
  console.log(
    JSON.stringify(
      { artifacts, checks: report.checks, errors: report.errors },
      null,
      2,
    ),
  );
} catch (error) {
  report.failure = String(error.stack || error);
  if (page) await capture("failure").catch(() => {});
  throw error;
} finally {
  await writeFile(
    join(artifacts, "report.json"),
    JSON.stringify(report, null, 2),
  );
  server.closeAllConnections();
  server.close();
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
