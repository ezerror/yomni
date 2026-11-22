import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import {
  appendFile,
  mkdir,
  readFile,
  readdir,
  writeFile,
} from "node:fs/promises";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect } from "@playwright/test";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { nativeContributionCall, workbenchPage } from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

// Run with real claude and codex executables on PATH (or set YOMNI_QA_CLI_BIN).
const host = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const artifacts = join(
  host,
  "artifacts/desktop",
  `api-harness-roundtrip-${Date.now()}`,
);
const profile = join(artifacts, "profile");
await mkdir(profile, { recursive: true });
const ledger = join(artifacts, "executions.txt");
const helper = join(artifacts, "record.cjs");
await writeFile(
  helper,
  `const receipt = require("node:crypto").randomUUID(); require("node:fs").appendFileSync(${JSON.stringify(ledger)}, receipt + "\\n"); console.log(receipt);\n`,
);
const command = `node "${helper.replaceAll("\\", "/")}"`;
const sequence = [
  "Yomni",
  "Claude Code",
  "Codex",
  "Pi",
  "Yomni",
  "Claude Code",
  "Codex",
  "Pi",
];
const replies = sequence.map(() => "reply-" + randomUUID());
const model = "roundtrip-model";
const key = "local-" + randomUUID();
const report = {
  artifacts,
  model,
  turns: [],
  requests: [],
  screenshots: [],
  errors: [],
};
console.log(artifacts);
let turn = -1,
  issued = false,
  app,
  page;
const finishFirstTurn = Promise.withResolvers();
const server = createServer(async (req, res) => {
  try {
    if (req.url === "/v1/models") {
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ data: [{ id: model }] }));
      return;
    }
    assert.equal(req.url, "/v1/chat/completions");
    assert.equal(req.headers.authorization, "Bearer " + key);
    let raw = "";
    for await (const part of req) raw += part;
    const body = JSON.parse(raw);
    assert.equal(body.model, model);
    const history = JSON.stringify(body.messages);
    const wireTools = body.tools?.map((t) => t.function?.name) ?? [];
    const isTurn = turn >= 0 && history.includes(`YOMNI-ROUND-${turn + 1}`);
    const row = {
      turn: turn + 1,
      primary: isTurn,
      roles: body.messages.map((m) => m.role),
      tools: wireTools,
    };
    report.requests.push(row);
    if (isTurn && turn === 0) {
      await finishFirstTurn.promise;
    }
    const askTool = isTurn && turn === 1 && !issued;
    const delta = { role: "assistant" };
    if (isTurn) {
      for (const reply of replies.slice(0, turn))
        assert.ok(
          history.includes(reply),
          `Turn ${turn + 1} missed earlier reply ${reply}`,
        );
      if (turn >= 2 || (issued && turn === 1)) {
        const receipt = (await readFile(ledger, "utf8")).trim();
        assert.match(receipt, /^[a-f0-9-]{36}$/);
        assert.ok(
          history.includes(receipt),
          `Turn ${turn + 1} missed the actual tool result`,
        );
        row.sawReceipt = true;
      }
    }
    if (askTool) {
      const shell = wireTools.find((name) => /^(Bash|PowerShell)$/i.test(name));
      assert.ok(shell, "Claude advertised a native shell tool");
      issued = true;
      delta.tool_calls = [
        {
          index: 0,
          id: "toolu_roundtrip",
          type: "function",
          function: {
            name: shell,
            arguments: JSON.stringify({
              command,
              description: "Append an isolated test receipt",
            }),
          },
        },
      ];
    } else delta.content = isTurn ? replies[turn] : "Local acceptance";
    const response = {
      id: "chatcmpl-" + randomUUID(),
      model,
      created: Math.floor(Date.now() / 1000),
    };
    if (body.stream === false) {
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          ...response,
          object: "chat.completion",
          choices: [
            {
              index: 0,
              message: delta,
              finish_reason: askTool ? "tool_calls" : "stop",
            },
          ],
        }),
      );
    } else {
      res.writeHead(200, { "content-type": "text/event-stream" });
      const chunk = (delta, finish_reason) =>
        `data: ${JSON.stringify({ ...response, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      res.end(
        chunk(delta, null) +
          chunk({}, askTool ? "tool_calls" : "stop") +
          "data: [DONE]\n\n",
      );
    }
  } catch (error) {
    report.errors.push(String(error));
    console.error("Endpoint", String(error));
    res
      .writeHead(400, { "content-type": "application/json" })
      .end(JSON.stringify({ error: { message: String(error) } }));
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
const configPath = join(artifacts, "config.yml");
await writeFile(configPath, stringify(config));
try {
  const plugins = await prepareBundledPlugins();
  const env = {
    ...process.env,
    YOMNI_TEST_DATA: profile,
    YOMNI_DATA_DIR: profile,
    YOMNI_DEFAULT_CONFIG: configPath,
    YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
    YOMNI_PLUGINS_DIR: plugins,
    ELECTRON_RENDERER_URL: "",
  };
  if (process.env.YOMNI_QA_CLI_BIN) {
    const path =
      Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "PATH";
    env[path] = process.env.YOMNI_QA_CLI_BIN + delimiter + (env[path] ?? "");
  }
  for (const key of [
    "ELECTRON_RUN_AS_NODE",
    "YOMNI_CONFIG",
    "YOMNI_DEV_BRIDGE_DIR",
  ])
    delete env[key];
  const launch = async () => {
    app = await electron.launch({
      args: [join(host, "tests/desktop/bootstrap.mjs")],
      cwd: host,
      env,
      timeout: 60000,
    });
    app
      .process()
      .stderr.on(
        "data",
        (chunk) => void appendFile(join(artifacts, "stderr.log"), chunk),
      );
    page = await workbenchPage(app);
    page.setDefaultTimeout(15000);
    await expect(page.locator(".composer textarea").last()).toBeVisible({
      timeout: 45000,
    });
  };
  await launch();
  const call = (alias, method, input) =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      alias,
      method,
      input,
    );
  const api = await call("modelOperations", "save", {
    name: "Roundtrip API",
    protocol: "openai-chat",
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: key,
    models: [model],
    defaultModel: model,
    enabled: true,
  });
  await call("modelOperations", "setDefault", {
    selection: { profileId: api.id, model, reasoningEffort: "none" },
  });
  await page.reload();
  for (const [index, engine] of sequence.entries()) {
    turn = index;
    if (turn === 4) {
      await app.close();
      app = undefined;
      await launch();
      await page
        .locator(`[data-sidebar-session="${report.sessionId}"]`)
        .first()
        .click();
    }
    const trigger = page.locator(".composer .yomni-model-trigger").last();
    const card = page.locator(".yomni-model-selector-card");
    const menu = page.locator(".yomni-picker-harnesses");
    await expect(async () => {
      if (!(await card.isVisible())) await trigger.click({ timeout: 2000 });
      if (!(await menu.isVisible()))
        await card
          .getByRole("button", { name: /^(运行引擎|Runtime)$/ })
          .click({ timeout: 2000 });
      await expect(menu).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15000 });
    const options = menu.getByRole("menuitemradio");
    for (const name of new Set(sequence))
      await expect(options.filter({ hasText: name })).toHaveCount(1);
    const choice = options.filter({ hasText: engine });
    if (index === 1)
      await expect(choice).toHaveAttribute("aria-checked", "true");
    await expect(choice).toContainText(
      ["Codex", "Claude Code"].includes(engine)
        ? /Compatibility|兼容/
        : /Direct|直连/,
    );
    if (index < 3) {
      const screenshot = `routes-${index + 1}.png`;
      await page.waitForTimeout(300);
      await page.screenshot({
        path: join(artifacts, screenshot),
        animations: "disabled",
      });
      report.screenshots.push(screenshot);
    }
    await choice.focus();
    await page.keyboard.press("Enter");
    await expect(menu).toBeHidden();
    await page.keyboard.press("Escape");
    const editor = page.locator(".composer textarea").last();
    await editor.fill(
      `YOMNI-ROUND-${index + 1} Continue the isolated roundtrip.`,
    );
    await editor.press("Enter");
    if (index === 0) {
      await expect
        .poll(
          () => report.requests.some((row) => row.turn === 1 && row.primary),
          { timeout: 30000 },
        )
        .toBe(true);
      await trigger.click();
      await card.getByRole("button", { name: /运行引擎|Runtime/i }).click();
      await options.filter({ hasText: "Claude Code" }).click();
      await page.keyboard.press("Escape");
      await expect(trigger).toContainText(/下一回合|下回合|Next turn/i);
      report.preselectedDuringRun = true;
      finishFirstTurn.resolve();
    }
    const answer = page.getByText(replies[index], { exact: true }).last();
    const until = Date.now() + 100000;
    while (Date.now() < until && !(await answer.isVisible())) {
      if (report.errors.length) throw Error(report.errors[0]);
      const journal = join(
        profile,
        "data/plugins/storage/yomni.run-state/state",
      );
      for (const file of await readdir(journal).catch(() => [])) {
        if (!file.endsWith(".events.jsonl")) continue;
        const data = await readFile(join(journal, file), "utf8");
        const failed = data
          .trimEnd()
          .split("\n")
          .filter((line) => line.endsWith("}"))
          .map((line) => JSON.parse(line))
          .find((event) => event.type === "run.failed");
        if (failed) throw Error(failed.payload.message);
      }
      const allow = page
        .getByRole("button", {
          name: /^(Allow|Allow once|允许|允许一次|仅允许一次|本次允许)$/i,
        })
        .filter({ visible: true })
        .first();
      if (await allow.isVisible()) await allow.click();
      await page.waitForTimeout(250);
    }
    await expect(answer).toBeVisible({ timeout: 1000 });
    await expect(trigger).not.toContainText(/下一回合|下回合|Next turn/i);
    const journals = (
      await readdir(join(profile, "data/plugins/storage/yomni.run-state/state"))
    ).filter((file) => file.endsWith(".events.jsonl"));
    assert.equal(
      journals.length,
      1,
      "All turns must run in one Yomni conversation",
    );
    report.sessionId = journals[0].replace(/\.events\.jsonl$/, "");
    report.turns.push({ engine, reply: replies[index], confirmed: true });
    console.log("Completed", index + 1, engine);
    if (index === 0) await call("appearance", "setMode", { mode: "dark" });
    if (index === 1) await resizeNativeWorkbench(app, page, 860, 760);
  }
  assert.equal(
    (await readFile(ledger, "utf8")).trim().split(/\r?\n/).length,
    1,
  );
  for (let turn = 3; turn <= sequence.length; turn++)
    assert.ok(
      report.requests.some((req) => req.turn === turn && req.sawReceipt),
    );
  assert.deepEqual(report.errors, []);
  report.executionCount = 1;
  await page.screenshot({
    path: join(artifacts, "completed.png"),
    animations: "disabled",
  });
} catch (error) {
  report.failure = String(error);
  if (page && !page.isClosed()) {
    await writeFile(
      join(artifacts, "failure-text.txt"),
      await page.locator("body").innerText(),
    );
    await page
      .screenshot({ path: join(artifacts, "failure.png") })
      .catch(() => {});
  }
  throw error;
} finally {
  finishFirstTurn.resolve();
  await app?.close();
  await writeFile(
    join(artifacts, "report.json"),
    JSON.stringify(report, null, 2),
  );
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
}
