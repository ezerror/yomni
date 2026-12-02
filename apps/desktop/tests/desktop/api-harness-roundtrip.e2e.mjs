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
import { fileURLToPath, pathToFileURL } from "node:url";
import { zstdDecompressSync } from "node:zlib";
import { _electron as electron, expect } from "@playwright/test";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { nativeContributionCall, nativeServiceCall, workbenchPage } from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

// Run with real claude and codex executables on PATH (or set YOMNI_QA_CLI_BIN).
const subscription = process.argv.includes("--subscription");
const reasoning = process.argv.includes("--reasoning");
assert.ok(!reasoning || subscription);
const nativeTools = process.argv.includes("--native-tools");
assert.ok(
  !nativeTools || subscription,
  "Native tool acceptance needs the subscription fixture",
);
const hostTools = nativeTools || process.argv.includes("--host-tools");
const roleMenu = process.argv.includes("--role-menu");
assert.ok(!roleMenu || (!subscription && !hostTools));
const host = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const artifacts = join(
  host,
  "artifacts/desktop",
  `${subscription ? "subscription" : "api"}-harness-roundtrip${reasoning ? "-reasoning" : roleMenu ? "-role-menu" : nativeTools ? "-native-tools" : hostTools ? "-host-tools" : ""}-${Date.now()}`,
);
const profile = join(artifacts, "profile");
await mkdir(profile, { recursive: true });
const sampleImage = nativeTools
  ? await readFile(join(host, "assets/yomni.png"), "base64")
  : undefined;
const workspace = join(artifacts, "workspace");
if (nativeTools) await mkdir(workspace, { recursive: true });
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
const roleMenuPrompt = "Send from a draft with a previously selected role.";
const roleMenuReply = "The isolated native harness answered.";
const searchQueries = sequence
  .slice(0, 4)
  .map((engine) => `MDN Array map JavaScript ${engine}`);
const searched = new Set();
const model = reasoning ? "gpt-6.2-sol" : subscription ? "gpt-6-luna" : "roundtrip-model";
const reasoningAlternates = reasoning ? ["gpt-6-luna"] : [];
const accountId = reasoning ? randomUUID() : "subscription-" + randomUUID();
const workspaceId = randomUUID();
const key = subscription
  ? `fixture.${Buffer.from(
      JSON.stringify({
        "https://api.openai.com/auth": {
          chatgpt_account_id: workspaceId,
          ...(nativeTools ? { chatgpt_plan_type: "plus" } : {}),
        },
      }),
    ).toString("base64url")}.signature`
  : "local-" + randomUUID();
const report = {
  artifacts,
  subscription,
  hostTools,
  nativeTools,
  nativeRequests: [],
  model,
  turns: [],
  requests: [],
  screenshots: [],
  errors: [],
};
console.log(artifacts);
let turn = -1,
  issued = false,
  nativeStage = 0,
  app,
  page;
const finishFirstTurn = Promise.withResolvers();
function callTool(tool, args) {
  return [
    {
      index: 0,
      id: "call_" + randomUUID(),
      type: "function",
      function: { ...tool, arguments: JSON.stringify(args) },
    },
  ];
}
function callNativeTool(tool, name, args) {
  if (tool) return callTool(tool, args);
  const source =
    name === "web__run"
      ? `const result = await tools.web__run(${JSON.stringify(args)}); text(result);`
      : `await tools.image_gen__imagegen(${JSON.stringify(args)}); text("Native image call completed");`;
  return [
    { function: { name: "exec", namespace: "functions", input: source } },
  ];
}
function sendResponses(res, content, tool) {
  const id = "resp_" + randomUUID();
  const custom = typeof tool?.input === "string";
  const item = tool
    ? {
        id: "fc_" + randomUUID(),
        type: custom ? "custom_tool_call" : "function_call",
        call_id: "call_" + randomUUID(),
        name: tool.name,
        ...(tool.namespace ? { namespace: tool.namespace } : {}),
        ...(custom ? { input: tool.input } : { arguments: tool.arguments }),
        status: "completed",
      }
    : {
        id: "msg_" + randomUUID(),
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: content, annotations: [] }],
      };
  const response = { id, model, object: "response" };
  const events = [
    {
      type: "response.created",
      response: { ...response, status: "in_progress", output: [] },
    },
    {
      type: "response.output_item.added",
      output_index: 0,
      item: {
        ...item,
        status: "in_progress",
        ...(tool
          ? custom
            ? { input: "" }
            : { arguments: "" }
          : { content: [] }),
      },
    },
    ...(custom
      ? [
          {
            type: "response.custom_tool_call_input.delta",
            output_index: 0,
            item_id: item.id,
            delta: tool.input,
          },
          {
            type: "response.custom_tool_call_input.done",
            output_index: 0,
            item_id: item.id,
            input: tool.input,
          },
        ]
      : tool
        ? [
            {
              type: "response.function_call_arguments.delta",
              output_index: 0,
              item_id: item.id,
              delta: tool.arguments,
            },
            {
              type: "response.function_call_arguments.done",
              output_index: 0,
              item_id: item.id,
              arguments: tool.arguments,
              name: tool.name,
            },
          ]
        : [
            {
              type: "response.content_part.added",
              output_index: 0,
              content_index: 0,
              item_id: item.id,
              part: { type: "output_text", text: "", annotations: [] },
            },
            {
              type: "response.output_text.delta",
              output_index: 0,
              content_index: 0,
              item_id: item.id,
              delta: content,
            },
            {
              type: "response.output_text.done",
              output_index: 0,
              content_index: 0,
              item_id: item.id,
              text: content,
            },
          ]),
    { type: "response.output_item.done", output_index: 0, item },
    {
      type: "response.completed",
      response: {
        ...response,
        status: "completed",
        output: [item],
        usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
      },
    },
  ];
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(
    events
      .map(
        (event, sequence_number) =>
          `event: ${event.type}\ndata: ${JSON.stringify({ ...event, sequence_number })}\n\n`,
      )
      .join(""),
  );
}
const server = createServer(async (req, res) => {
  try {
    if (req.url === "/v1/models") {
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ data: [{ id: model }] }));
      return;
    }
    assert.equal(req.headers.authorization, "Bearer " + key);
    if (subscription)
      assert.equal(req.headers["chatgpt-account-id"], workspaceId);
    const parts = [];
    for await (const part of req) parts.push(part);
    const bytes = Buffer.concat(parts);
    const body = JSON.parse(
      (req.headers["content-encoding"] === "zstd"
        ? zstdDecompressSync(bytes)
        : bytes
      ).toString(),
    );
    if (nativeTools && req.url === "/backend-api/codex/alpha/search") {
      assert.equal(body.model, model);
      assert.equal(
        body.commands?.search_query?.[0]?.q,
        "Yomni native search acceptance",
      );
      assert.equal(req.headers["x-openai-actor-authorization"], undefined);
      report.nativeRequests.push("search");
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          output: "Native search receipt",
          results: [
            {
              type: "text_result",
              ref_id: "turn0search0",
              url: "https://example.org/native-search",
            },
          ],
        }),
      );
      return;
    }
    if (nativeTools && req.url === "/backend-api/codex/images/generations") {
      assert.match(body.model, /^gpt-image-/);
      assert.equal(body.prompt, "Render the acceptance fixture");
      assert.equal(req.headers["x-openai-actor-authorization"], undefined);
      report.nativeRequests.push("image");
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          created: 1,
          data: [{ b64_json: sampleImage }],
        }),
      );
      return;
    }
    assert.equal(
      req.url,
      subscription ? "/backend-api/codex/responses" : "/v1/chat/completions",
    );
    assert.equal(body.model, model);
    const messages = subscription ? body.input : body.messages;
    const history = JSON.stringify(messages);
    const wireTools = [
      ...(body.tools ?? []),
      ...(body.additional_tools ?? []),
      ...(subscription
        ? messages.flatMap((message) => message.tools ?? [])
        : []),
    ].flatMap((tool) =>
      tool.type === "namespace"
        ? tool.tools.map((child) => ({
            name: child.name,
            namespace: tool.name,
          }))
        : [{ name: tool.name ?? tool.function?.name }],
    );
    const isTurn = turn >= 0 && history.includes(`YOMNI-ROUND-${turn + 1}`);
    const isRoleMenuTurn = roleMenu && history.includes(roleMenuPrompt);
    const row = {
      turn: turn + 1,
      primary: isTurn || isRoleMenuTurn,
      roles: messages.map((m) => m.role ?? m.type),
      ...(reasoning ? {
        reasoningEffort: body.reasoning?.effort,
        reasoningProbe: history.match(/Verify launcher selection (max|ultra)/)?.[1],
      } : {}),
      tools: wireTools.map(({ name, namespace }) =>
        namespace ? `${namespace}/${name}` : name,
      ),
    };
    report.requests.push(row);
    if (isTurn && turn === 0) {
      await finishFirstTurn.promise;
    }
    const askTool = !hostTools && isTurn && turn === 1 && !issued;
    const delta = { role: "assistant" };
    if (isTurn) {
      for (const reply of replies.slice(0, turn))
        assert.ok(
          history.includes(reply),
          `Turn ${turn + 1} missed earlier reply ${reply}`,
        );
      if (!hostTools && (turn >= 2 || (issued && turn === 1))) {
        const receipt = (await readFile(ledger, "utf8")).trim();
        assert.match(receipt, /^[a-f0-9-]{36}$/);
        assert.ok(
          history.includes(receipt),
          `Turn ${turn + 1} missed the actual tool result`,
        );
        row.sawReceipt = true;
      }
    }
    if (hostTools && isTurn) {
      const search = wireTools.find(({ name }) =>
        /(?:^|__)web_search(?:_[a-f0-9]{16})?$/.test(name ?? ""),
      );
      const nativeSearch = wireTools.find(
        ({ name, namespace }) => namespace === "web" && name === "run",
      );
      const nativeImage = wireTools.find(
        ({ name, namespace }) =>
          namespace === "image_gen" && name === "imagegen",
      );
      const findTool = wireTools.find(({ name }) =>
        /(?:^|__)yomni_tool_search$/.test(name ?? ""),
      );
      if (nativeTools && sequence[turn] === "Codex") {
        const codeMode = wireTools.some(
          ({ name, namespace }) => namespace === "functions" && name === "exec",
        );
        assert.ok(
          nativeSearch || codeMode,
          "Codex subscription exposes native search or Code Mode",
        );
        assert.ok(
          nativeImage || codeMode,
          "Codex subscription exposes native image generation or Code Mode",
        );
        assert.ok(
          findTool,
          "The Yomni on-demand tool catalog remains available",
        );
      } else if (nativeTools) {
        assert.equal(nativeSearch, undefined);
        assert.equal(nativeImage, undefined);
      }
      if (turn >= searchQueries.length) {
        assert.equal(
          search,
          undefined,
          `${sequence[turn]} still exposes disabled web_search`,
        );
        delta.content = replies[turn];
      } else if (!searched.has(turn)) {
        assert.ok(search, `${sequence[turn]} did not advertise web_search`);
        searched.add(turn);
        delta.tool_calls = callTool(search, {
          query: searchQueries[turn],
          maxResults: 2,
        });
      } else if (nativeTools && turn === 2 && nativeStage > 0) {
        if (nativeStage === 1) {
          nativeStage = 2;
          assert.match(
            history,
            /name\\"\s*:\s*\\"image_generate/,
            "Yomni still offers its image plugin",
          );
          delta.tool_calls = callNativeTool(nativeSearch, "web__run", {
            search_query: [{ q: "Yomni native search acceptance" }],
          });
        } else if (nativeStage === 2) {
          nativeStage = 3;
          assert.ok(
            history.includes("Native search receipt"),
            "The native search result reached the model",
          );
          delta.tool_calls = callNativeTool(
            nativeImage,
            "image_gen__imagegen",
            {
              prompt: "Render the acceptance fixture",
            },
          );
        } else {
          assert.deepEqual(report.nativeRequests, ["search", "image"]);
          assert.match(
            history,
            /generated_images|Native image call completed/,
            "The native image result reached the model",
          );
          delta.content = replies[turn];
        }
      } else {
        const result = messages
          .filter(
            (message) =>
              message.type === "function_call_output" ||
              message.role === "tool",
          )
          .at(-1);
        const output = JSON.stringify(result ?? {});
        assert.ok(
          output.includes(searchQueries[turn]),
          `${sequence[turn]} missed its host search result: ${output.slice(0, 500)}`,
        );
        const status = output.match(
          /\\?"status\\?"\s*:\s*\\?"(ok|no_results|challenge|layout_changed)\\?"/,
        )?.[1];
        assert.ok(status, output.slice(0, 500));
        row.sawSearchResult = true;
        row.searchStatus = status;
        if (nativeTools && turn === 2) {
          nativeStage = 1;
          delta.tool_calls = callTool(findTool, { query: "image_generate" });
        } else delta.content = replies[turn];
      }
    } else if (askTool) {
      const shell = wireTools.find(({ name }) =>
        /^(Bash|PowerShell)$/i.test(name ?? ""),
      );
      assert.ok(shell, "Claude advertised a native shell tool");
      issued = true;
      delta.tool_calls = [
        {
          index: 0,
          id: "toolu_roundtrip",
          type: "function",
          function: {
            name: shell.name,
            arguments: JSON.stringify({
              command,
              description: "Append an isolated test receipt",
            }),
          },
        },
      ];
    } else if (isTurn) delta.content = replies[turn];
    else delta.content = isRoleMenuTurn ? roleMenuReply : "Local acceptance";
    if (subscription) {
      assert.equal(body.store, false);
      if (isTurn && turn === 2) assert.equal(body.service_tier, "priority");
      else if (isTurn && turn === 6) assert.equal(body.service_tier, "default");
      else assert.notEqual(body.service_tier, "priority");
      row.serviceTier = body.service_tier ?? null;
      sendResponses(res, delta.content, delta.tool_calls?.[0].function);
      return;
    }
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
              finish_reason: delta.tool_calls ? "tool_calls" : "stop",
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
          chunk({}, delta.tool_calls ? "tool_calls" : "stop") +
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
if (roleMenu) config.profiles.default.plugins["yomni.memory"].enabled = false;
const configPath = join(artifacts, "config.yml");
await writeFile(configPath, stringify(config));
const bootstrap = subscription
  ? join(artifacts, "subscription-bootstrap.mjs")
  : join(host, "tests/desktop/bootstrap.mjs");
if (subscription) {
  const accountFile = join(
    profile,
    "data/plugins/storage/yomni.model-accounts/accounts.json",
  );
  await mkdir(dirname(accountFile), { recursive: true });
  const account = {
    id: accountId,
    vendorId: "openai-codex",
    vendorName: "OpenAI (ChatGPT Plus/Pro)",
    label: "OpenAI (ChatGPT Plus/Pro)",
    models: [model, ...reasoningAlternates].map((id) => ({
        id,
        name: id === "gpt-6-luna" ? "GPT-6 Luna" : "GPT-6.2 Sol",
        api: "openai-codex-responses",
        baseUrl: "https://chatgpt.com/backend-api",
        ...(nativeTools ? { supportsImages: true } : {}),
        contextWindow: 272000,
        maxTokens: 128000,
        reasoningEfforts: ["none", "low"],
    })),
    selectedModelIds: [model, ...reasoningAlternates],
    enabled: true,
    updatedAt: new Date().toISOString(),
  };
  const credential = {
    type: "oauth",
    access: key,
    refresh: "test-only",
    expires: Date.now() + 3600000,
  };
  await writeFile(
    bootstrap,
    `
    import { app, safeStorage } from "electron";
    import { existsSync, writeFileSync } from "node:fs";
    app.setPath("userData", ${JSON.stringify(profile)});
    app.once("ready", () => {
      const path = ${JSON.stringify(accountFile)};
      if (existsSync(path)) return;
      const account = ${JSON.stringify(account)};
      account.encryptedCredential = safeStorage.encryptString(${JSON.stringify(JSON.stringify(credential))}).toString("base64");
      writeFileSync(path, JSON.stringify([account]), { flag: "wx" });
    });
    const fetch = globalThis.fetch;
    globalThis.WebSocket = class FixtureWebSocket extends globalThis.WebSocket {
      constructor(url, options) {
        if (new URL(url).hostname === "chatgpt.com")
          throw new Error("The subscription fixture uses the HTTP stream");
        super(url, options);
      }
    };
    const fixtureFetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.origin !== "https://chatgpt.com") return fetch(input, init);
      if (!["/backend-api/codex/responses", "/backend-api/codex/alpha/search", "/backend-api/codex/images/generations"].includes(url.pathname))
        return Promise.resolve(new Response(null, { status: 404 }));
      return fetch(${JSON.stringify("http://127.0.0.1:" + server.address().port)} + url.pathname, init);
    };
    // Keep the fixture in place when the desktop installs its Chromium fetch adapter.
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      get: () => fixtureFetch,
      set: () => {},
    });
    await import(${JSON.stringify(pathToFileURL(join(host, "out/main/index.js")).href)});
  `,
  );
}
async function checkRoleMenu(call) {
  const roleButton = page
    .locator(".composer-project-bar:visible")
    .getByRole("button", {
      name: /Choose an assistant or team|选择智能体或团队/,
    });
  const role = /^(Code Reviewer|代码审查员)$/;
  const editor = page.locator(".composer textarea").last();
  const trigger = page.locator(".composer .yomni-model-trigger").last();
  const card = page.locator(".yomni-model-selector-card");
  const menu = page.locator(".yomni-picker-harnesses");
  async function chooseRuntime(engine) {
    await trigger.click();
    await card.getByRole("button", { name: /^(Runtime|运行引擎)$/ }).click();
    await menu.getByRole("menuitemradio").filter({ hasText: engine }).click();
    await expect(menu).toBeHidden();
    await page.keyboard.press("Escape");
    if (await card.isVisible()) await page.keyboard.press("Escape");
    await expect(card).toBeHidden();
  }
  async function capture(name) {
    await page.screenshot({
      path: join(artifacts, name),
      animations: "disabled",
    });
    report.screenshots.push(name);
  }

  await expect(roleButton).toHaveText("Yomni");
  await roleButton.click();
  await page.getByRole("menuitem", { name: role }).click();
  await expect(roleButton).toHaveText(role);
  await editor.fill(roleMenuPrompt);
  await capture("role-selected.png");

  for (const [unsupported, supported] of [
    ["Claude Code", "Pi"],
    ["Codex", "Yomni"],
  ]) {
    await chooseRuntime(unsupported);
    await expect(roleButton).toHaveCount(0);
    await expect(editor).toHaveValue(roleMenuPrompt);
    await capture(
      `role-hidden-${unsupported.toLowerCase().replaceAll(" ", "-")}.png`,
    );
    await chooseRuntime(supported);
    await expect(roleButton).toHaveText(role);
    await expect(editor).toHaveValue(roleMenuPrompt);
  }
  await capture("role-restored.png");

  await call("appearance", "setMode", { mode: "dark" });
  await expect(page.locator(".desktop-appearance").first()).toHaveAttribute(
    "data-theme",
    "dark",
  );
  await resizeNativeWorkbench(app, page, 860, 760);
  await chooseRuntime("Codex");
  await expect(roleButton).toHaveCount(0);
  await capture("role-hidden-codex-dark-narrow.png");
  await editor.press("Enter");
  await expect(
    page.getByText(roleMenuReply, { exact: true }).last(),
  ).toBeVisible({
    timeout: 60000,
  });
  const journals = (
    await readdir(join(profile, "data/plugins/storage/yomni.run-state/state"))
  ).filter((file) => file.endsWith(".events.jsonl"));
  assert.equal(journals.length, 1);
  const sessionId = journals[0].replace(/\.events\.jsonl$/, "");
  const conversation = await call("workflowQuery", "get", {
    args: [sessionId],
  });
  assert.ok(
    conversation.messages.some(({ content }) => content === roleMenuPrompt),
  );
  assert.equal(conversation.executionBinding, undefined);
  assert.ok(
    report.requests.some(
      ({ primary, tools }) =>
        primary &&
        tools.some((tool) => /^(exec_command|shell_command)$/.test(tool)),
    ),
    "The Codex CLI forwarded the turn to the isolated API",
  );
  assert.deepEqual(report.errors, []);
  report.sessionId = sessionId;
  report.roleMenu = {
    hiddenFor: ["Claude Code", "Codex"],
    restoredFor: ["Pi", "Yomni"],
    sentAsOrdinary: "Codex",
  };
  await capture("ordinary-codex-completed.png");
}

try {
  const plugins =
    process.env.YOMNI_E2E_PLUGINS ?? (await prepareBundledPlugins());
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
      args: [bootstrap],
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
  const api = subscription
    ? { id: accountId }
    : await call("modelOperations", "save", {
        name: "Roundtrip API",
        protocol: "openai-chat",
        baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
        apiKey: key,
        models: [model],
        defaultModel: model,
        enabled: true,
      });
  if (nativeTools)
    await call("projectOperations", "importDirectory", {
      path: workspace,
      displayName: "Native subscription tools",
    });
  await call("modelOperations", "setDefault", {
    selection: { profileId: api.id, model, reasoningEffort: "none" },
  });
  await page.reload();
  if (reasoning) await checkReasoningLauncher();
  else if (roleMenu) await checkRoleMenu(call);
  else await checkRoundtrip(call, launch);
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

async function checkReasoningLauncher() {
  const add = page.locator(".conversation-tabs").getByRole("button", {
    name: /^(Add tab|添加标签页)$/,
  });
  const launcher = page.locator(".tab-launcher-configuration");
  const group = launcher.getByRole("radiogroup");
  const open = async () => {
    await add.click();
    await page.getByRole("button", {
      name: /Codex.*(?:启动|选项)|Launch options for Codex/,
    }).click();
    await expect(group.getByRole("radio", { name: /^(Ultra|超高)$/ })).toBeVisible();
  };
  await open();
  await launcher.locator('[data-model-id$="/gpt-6-luna"]').click();
  await expect(group.getByRole("radio")).toHaveCount(5);
  await expect(group.getByRole("radio", { name: /^(Ultra|超高)$/ })).toHaveCount(0);
  await launcher.locator('[data-model-id$="/gpt-6.2-sol"]').click();
  await expect(group.getByRole("radio")).toHaveCount(6);
  await page.keyboard.press("Escape");
  await expect(launcher).toBeHidden();
  if (await page.getByRole("dialog", { name: /^(Add tab|添加标签页)$/ }).isVisible())
    await page.keyboard.press("Escape");
  await resizeNativeWorkbench(app, page, 880, 680);
  for (const [index, effort] of ["max", "ultra"].entries()) {
    const mode = index ? "dark" : "light";
    await nativeServiceCall(page, "appearance", "setMode", { mode });
    await page.evaluate((mode) =>
      localStorage.setItem("yomni.theme", JSON.stringify({ mode })), mode);
    await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
    await open();
    const choice = group.getByRole("radio", {
      name: effort === "max" ? /^(Maximum|最大)$/ : /^(Ultra|超高)$/,
    });
    await choice.press("Space");
    await expect(choice).toBeChecked();
    const screenshot = `launcher-${effort}-${mode}.png`;
    await page.screenshot({ path: join(artifacts, screenshot), animations: "disabled" });
    report.screenshots.push(screenshot);
    await launcher.getByRole("button", { name: /^(Open chat|打开聊天)$/ }).click();
    const prompt = `Verify launcher selection ${effort}`;
    const editor = page.locator(".composer textarea").last();
    await editor.fill(prompt);
    await editor.press("Enter");
    await expect(page.getByText("Local acceptance", { exact: true }).last()).toBeVisible({
      timeout: 45000,
    });
    await expect.poll(() =>
      report.requests.find((row) => row.reasoningProbe === effort)?.reasoningEffort,
    ).toBe(effort === "ultra" ? "xhigh" : "max");
  }
  // Codex handles Ultra locally and emits xhigh in its Responses request.
  const cliHome = join(profile, "data/plugins/storage/yomni.model-cli/api-homes");
  const nativeEfforts = new Set();
  for (const entry of await readdir(cliHome, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/^rollout-.*\.jsonl$/.test(entry.name)) continue;
    const rollout = await readFile(join(entry.parentPath, entry.name), "utf8");
    for (const line of rollout.trim().split(/\r?\n/)) {
      const item = JSON.parse(line);
      if (item.type === "turn_context" && item.payload.model === model)
        nativeEfforts.add(item.payload.effort);
    }
  }
  assert.deepEqual(nativeEfforts, new Set(["max", "ultra"]));
  report.nativeReasoningEfforts = [...nativeEfforts];
  await open();
  await group.getByText(/^(Ultra|超高)$/).click();
  await launcher.getByRole("button", {
    name: /^(Open terminal|打开终端)$/,
  }).click();
  const terminal = page.locator(".panel-main-content .xterm-rows");
  await expect(terminal).toContainText(/OpenAI Codex|Trust this folder/i, {
    timeout: 30000,
  });
  report.terminalOpened = true;
  console.log("Codex launcher reasoning, native turns, and request payload passed");
  assert.deepEqual(report.errors, []);
}

async function checkRoundtrip(call, launch) {
  if (hostTools)
    await call("toolsManagement", "setLoadingMode", {
      tools: ["web_search"],
      mode: "resident",
    });
  for (const [index, engine] of sequence.entries()) {
    turn = index;
    if (turn === 4) {
      if (hostTools) {
        await call("toolsManagement", "setLoadingMode", {
          tools: ["web_search"],
          mode: "off",
        });
      } else {
        await app.close();
        app = undefined;
        await launch();
        await page
          .locator(`[data-sidebar-session="${report.sessionId}"]`)
          .first()
          .click();
      }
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
      engine === "Claude Code" || (engine === "Codex" && !subscription)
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
    if (subscription) {
      const fast = card.getByRole("button", { name: /^(快速模式|Fast mode)$/ });
      if (engine === "Codex") {
        await expect(fast).toHaveAttribute("aria-pressed", "false");
        await fast.click();
        await expect(fast).toHaveAttribute("aria-pressed", "true");
        if (index === 6) {
          await fast.click();
          await expect(fast).toHaveAttribute("aria-pressed", "false");
        } else {
          const screenshot = "fast-on.png";
          await page.screenshot({
            path: join(artifacts, screenshot),
            animations: "disabled",
          });
          report.screenshots.push(screenshot);
        }
      } else await expect(fast).toHaveCount(0);
    }
    await page.keyboard.press("Escape");
    if (await card.isVisible()) await page.keyboard.press("Escape");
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
    if (hostTools && index < searchQueries.length) {
      const activity = page
        .locator(".process-turn")
        .filter({ has: answer })
        .locator(".yomni-agent-activity-toggle");
      await expect(activity).toBeVisible();
      if ((await activity.getAttribute("aria-expanded")) === "false")
        await activity.click();
      await expect(
        page.getByText(searchQueries[index], { exact: true }).last(),
      ).toBeVisible();
      if (nativeTools && index === 2) {
        const nativeTurn = page
          .locator(".process-turn")
          .filter({ has: answer });
        const imageTool = nativeTurn
          .locator(".yomni-tool-execution-summary")
          .filter({ hasText: /生成图片|Image generation|Generate image/i });
        await expect(imageTool).toBeVisible();
        if ((await imageTool.getAttribute("aria-expanded")) === "false")
          await imageTool.click();
        const image = nativeTurn.getByRole("img", {
          name: /^(工具图片|Tool image)$/,
        });
        await expect(image).toBeVisible();
        await image.scrollIntoViewIfNeeded();
      }
      await page.waitForTimeout(300);
      const screenshot = `search-${index + 1}.png`;
      await page.screenshot({
        path: join(artifacts, screenshot),
        animations: "disabled",
      });
      report.screenshots.push(screenshot);
    }
    if (index === 0) await call("appearance", "setMode", { mode: "dark" });
    if (index === 1) await resizeNativeWorkbench(app, page, 860, 760);
  }
  if (hostTools) {
    assert.equal(searched.size, searchQueries.length);
    assert.equal(
      report.requests.filter((req) => req.sawSearchResult).length,
      searchQueries.length,
    );
    const journal = await readFile(
      join(
        profile,
        "data/plugins/storage/yomni.run-state/state",
        `${report.sessionId}.events.jsonl`,
      ),
      "utf8",
    );
    const toolStarts = journal
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter(
        (event) =>
          event.type === "tool.started" &&
          /(?:web_search|mcp__yomni__)/.test(JSON.stringify(event.payload)),
      );
    assert.equal(
      toolStarts.length,
      searchQueries.length,
      "Each web search has one host tool event",
    );
    report.executionCount = searched.size;
  } else {
    assert.equal(
      (await readFile(ledger, "utf8")).trim().split(/\r?\n/).length,
      1,
    );
    for (let turn = 3; turn <= sequence.length; turn++)
      assert.ok(
        report.requests.some((req) => req.turn === turn && req.sawReceipt),
      );
    report.executionCount = 1;
  }
  assert.deepEqual(report.errors, []);
  await page.screenshot({
    path: join(artifacts, "completed.png"),
    animations: "disabled",
  });
}
