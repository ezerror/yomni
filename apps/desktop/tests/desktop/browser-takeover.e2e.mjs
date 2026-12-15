import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { _electron as electron, expect } from "@playwright/test";
import { parse, stringify } from "yaml";
import {
  nativeContributionCall,
  nativeServiceCall,
  workbenchPage,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";

const engine = process.argv[2] ?? "yomni";
assert.ok(["yomni", "codex", "claude"].includes(engine));
const host = process.cwd();
const artifacts = join(
  host,
  "artifacts/desktop",
  `browser-takeover-${engine}-${Date.now()}`,
);
const profile = join(artifacts, "profile");
const workspace = join(artifacts, "workspace");
await mkdir(profile, { recursive: true });
await mkdir(workspace);
const configPath = join(artifacts, "config.yml");
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
await writeFile(configPath, stringify(config));
const plugins = await prepareBundledPlugins();
const fixture = await readFile(
  join(host, "../../plugins/model-cli/tests/fixtures/mock-codex.cjs"),
  "utf8",
);
// These two local protocol peers exercise the real desktop host-tool gateway.
async function exercise(url, target) {
  if (new URL(url).hostname !== "127.0.0.1")
    throw Error("Expected local gateway");
  async function call(name, args) {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        authorization: "Bearer " + process.env.YOMNI_HOST_TOOL_TOKEN,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    const value = await response.json();
    if (!value.result?.content?.[0]?.text || value.result?.isError)
      throw Error(JSON.stringify(value).slice(0, 300));
    return JSON.parse(value.result.content[0].text);
  }
  async function tool(name, input) {
    const found = await call("yomni_tool_search", { query: name });
    if (!JSON.stringify(found).includes(name))
      throw Error(
        "No definition for " + name + " " + JSON.stringify(found).slice(0, 180),
      );
    return call("yomni_tool_call", { tool: name, input });
  }
  const reply = await tool("browser_create", { url: target });
  if (reply.takeover !== "returned")
    throw Error("Missing handoff: " + JSON.stringify(reply).slice(0, 250));
  const next = await tool("browser_get_tab_content", {
    instanceId: reply.instanceId,
  });
  if (!next.text.includes("Fixture workspace ready"))
    throw Error("Page did not resume");
}
function claudePeer(target) {
  if (process.argv.includes("auth")) {
    console.log(
      JSON.stringify({ loggedIn: true, email: "fixture@example.test" }),
    );
    process.exit(0);
  }
  const send = (value) => console.log(JSON.stringify(value));
  require("node:readline")
    .createInterface({ input: process.stdin })
    .on("line", async (line) => {
      const input = JSON.parse(line);
      if (input.type === "control_request")
        send({
          type: "control_response",
          response: {
            subtype: "success",
            request_id: input.request_id,
            response: {
              models: [{ value: "fixture", displayName: "Fixture" }],
            },
          },
        });
      if (input.type !== "user") return;
      const config = JSON.parse(
        process.argv[process.argv.indexOf("--mcp-config") + 1],
      );
      await exercise(config.mcpServers.yomni.url, target).catch((e) => {
        require("fs").writeFileSync(__filename + ".error", String(e));
        process.exit(1);
      });
      send({
        type: "assistant",
        message: {
          content: [{ type: "text", text: "Resumed in the same tab." }],
        },
      });
      send({
        type: "result",
        subtype: "success",
        session_id: "fixture-session",
        result: "Resumed in the same tab.",
      });
    });
}
const pathFor = (engine) => join(artifacts, engine + ".cjs");
const pathKey = Object.keys(process.env).find((key) => /^path$/i.test(key));
console.log(artifacts);
const app = await electron.launch({
  args: ["--disable-gpu", join(host, "tests/desktop/bootstrap.mjs")],
  cwd: host,
  env: {
    ...process.env,
    [pathKey]: [artifacts, process.env[pathKey]].join(delimiter),
    YOMNI_TEST_DATA: profile,
    YOMNI_DATA_DIR: profile,
    YOMNI_DEFAULT_CONFIG: configPath,
    YOMNI_PLUGINS_DIR: plugins,
    YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
    ELECTRON_RENDERER_URL: "",
  },
  timeout: 45000,
});
const server = createServer(respond);
let page;
try {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  page = await workbenchPage(app);
  page.setDefaultTimeout(22000);
  page.on("console", (m) => {
    if (m.type() === "error") console.log(m.text().slice(0, 1500));
  });
  const rendererErrors = [];
  page.on("pageerror", (error) => rendererErrors.push(error.message));
  const capture = async (file) => {
    // The disclosure height is animated by Motion outside CSS transitions.
    await page.waitForTimeout(550);
    await page.screenshot({
      path: join(artifacts, file),
      animations: "disabled",
    });
  };
  const call = (alias, method, input = {}) =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      alias,
      method,
      input,
    );
  const write = (method, ...args) => call("workflowWrite", method, { args });
  await expect(
    page.locator(".composer :is(textarea,.composer-rich-input):visible").last(),
  ).toBeVisible({ timeout: 30000 });
  const model = "review-fixture";
  const connection = await call("modelOperations", "save", {
    name: "Transcript QA",
    protocol: "openai-chat",
    baseUrl: "http://127.0.0.1:" + server.address().port + "/v1",
    apiKey: "isolated-fixture",
    models: [model],
    defaultModel: model,
    enabled: true,
  });
  await call("projectOperations", "importDirectory", {
    path: workspace,
    displayName: "Transcript QA",
  });
  const project = (await call("projects", "list")).items.find(
    ({ path }) => path === workspace,
  );
  assert.ok(project);
  const appearance = (mode) =>
    nativeServiceCall(page, "appearance", "setMode", { mode });
  const base = "http://127.0.0.1:" + server.address().port;
  {
    console.log("Testing", engine);
    const url = JSON.stringify(base + "/" + engine);
    let profileId = connection.id;
    if (engine !== "yomni") {
      const peer =
        engine === "claude"
          ? claudePeer.toString() + "\nclaudePeer(" + url + ");"
          : fixture
              .replace(
                "callHostTool().catch(() => process.exit(1))",
                "callHostTool().catch(e=>{record({error:String(e)});process.exit(1)})",
              )
              .replace('mode === "mcp"', "true")
              .replace(
                /async function callHostTool\(\)[\s\S]*?\n\}/,
                'async function callHostTool(){ const config = process.argv.find(a=>a.startsWith("mcp_servers.yomni=")); await exercise(config.split(\'"\')[1],' +
                  url +
                  "); complete(); }",
              )
              .replace("native answer", "Resumed in the same tab.");
      await writeFile(
        pathFor(engine),
        'if(process.argv.includes("--version")) {console.log("1.0.0");process.exit(0);}\n' +
          exercise.toString() +
          "\n" +
          peer,
      );
      profileId = (
        await call("connectionOperations", "save", {
          name: "Offline " + engine,
          adapterId: engine,
          executable: pathFor(engine),
          authentication: "cli",
          models: ["fixture"],
          enabled: true,
        })
      ).id;
    }
    const { id } = await write("create", project.id);
    for (const [role, content] of [
      ["user", "Local check"],
      ["assistant", "Ready"],
    ]) {
      await write(
        "appendMessage",
        id,
        {
          id: randomUUID(),
          createdAt: new Date().toISOString(),
          role,
          content,
        },
        project.id,
      );
    }
    await write("update", id, { title: engine + " takeover" });
    await page.evaluate(
      ({ key, selection }) => {
        localStorage.setItem(key, JSON.stringify(selection));
        localStorage.setItem("yomni.locale", "zh-CN");
      },
      {
        key:
          "yomni.conversation.model.v1:" +
          encodeURIComponent(project.id) +
          ":" +
          encodeURIComponent(id),
        selection: {
          profileId,
          model: engine === "yomni" ? model : "fixture",
          reasoningEffort: engine === "codex" ? "high" : "none",
        },
      },
    );
    await page.reload();
    await page
      .locator('.app-sidebar [data-sidebar-session="' + id + '"]:visible')
      .last()
      .click();
    await appearance(engine === "codex" ? "light" : "dark");
    await resizeNativeWorkbench(
      app,
      page,
      engine === "claude" ? 1100 : 1380,
      840,
    );
    const pane = page.locator(
      '.conversation-pane[data-conversation-id="' +
        id +
        '"][data-conversation-visible=true]',
    );
    const input = pane
      .locator(".composer :is(textarea,.composer-rich-input):visible")
      .last();
    await expect(input).toBeEditable();
    await input.fill("Browser takeover check " + engine);
    await input.press("Enter");
    const handoff = pane.locator(".yomni-manual-browser:visible");
    await expect(handoff).toBeVisible({ timeout: 20000 });
    const finish = handoff.getByRole("button", {
      name: engine === "yomni" ? "完成登录" : "完成验证",
    });
    await expect(finish).toBeVisible();
    await expect(handoff.locator("input,textarea")).toHaveCount(0);
    await expect(handoff).toContainText("127.0.0.1");
    const target = base + "/" + engine;
    const fieldVisible = await app.evaluate(async ({ webContents }, target) => {
      const tab = webContents
        .getAllWebContents()
        .find((t) => t.getURL() === target);
      if (!tab) throw Error("Original tab missing");
      return tab.executeJavaScript(`(() => {
        const rect = document.querySelector("input").getBoundingClientRect();
        return rect.width > 0 && rect.left >= 0 && rect.right <= document.documentElement.clientWidth;
      })()`);
    }, target);
    assert.ok(
      fieldVisible,
      "The takeover field must fit inside the browser panel",
    );
    await capture(engine + "-takeover.png");
    await expect(
      pane.getByText("Resumed in the same tab.", { exact: true }),
    ).toHaveCount(0);
    await finish.press("Enter");
    await expect(handoff).toContainText("仍需要你操作");
    await app.evaluate(async ({ webContents }, target) => {
      const tab = webContents
        .getAllWebContents()
        .find((t) => t.getURL() === target);
      if (!tab) throw Error("Original tab missing");
      await tab.executeJavaScript("document.querySelector('button').click()");
    }, target);
    await finish.click();
    await expect(handoff).toHaveCount(0);
    await expect(
      pane.getByText("Resumed in the same tab.", { exact: true }).last(),
    ).toBeVisible({ timeout: 20000 });
    await capture(engine + "-resumed.png");
    if (engine === "yomni") {
      // The page now only has a sign-in link. An explicit request can still
      // bring it back, but skipping that request must never mean success.
      await input.fill("Manual takeover fixture");
      await input.press("Enter");
      await expect(handoff).toContainText("完成操作", { timeout: 15000 });
      await handoff.getByRole("button", { name: "跳过" }).click();
      await expect(
        pane.getByText("Skipped safely.", { exact: true }).last(),
      ).toBeVisible({ timeout: 15000 });
      await expect(handoff).toHaveCount(0);
    }
    console.log(engine, "takeover, recheck and resumed page verified");
  }
  assert.deepEqual(
    rendererErrors,
    [],
    "Renderer errors during transcript acceptance",
  );
} catch (error) {
  if (page && !page.isClosed()) {
    await page
      .screenshot({ path: join(artifacts, "failure.png") })
      .catch(() => {});
    await writeFile(
      join(artifacts, "failure.txt"),
      await page.locator("body").innerText(),
    ).catch(() => {});
  }
  throw error;
} finally {
  server.close();
  await app.close();
}

async function respond(request, response) {
  if (request.method === "GET") {
    const gate =
      request.url === "/yomni"
        ? '<h1>Sign in</h1><input type="password">'
        : request.url === "/codex"
          ? '<h1>Enter code</h1><input autocomplete="one-time-code">'
          : '<h1>Verify you are human</h1><input name="captcha">';
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(
      "<title>Local workspace</title><style>:root{color-scheme:light dark}body{font:14px system-ui;margin:26px 26px 26px 850px;width:210px;color:CanvasText;background:Canvas;max-width:210px}h1{font-size:20px}button,input{max-width:100%;box-sizing:border-box;padding:8px;border-radius:10px;border:1px solid #aaa;display:block;margin:16px 0}</style>" +
        gate +
        "<button onclick=\"document.body.innerHTML='Fixture workspace ready <a href=#>Sign in</a>'\">Finish local step</button>",
    );
    return;
  }
  let raw = "";
  for await (const chunk of request) raw += chunk;
  const body = JSON.parse(raw);
  const last = body.messages.at(-1);
  const result = JSON.stringify(last.content);
  const delta = { role: "assistant" };
  const explicit = JSON.stringify(
    body.messages.findLast((m) => m.role === "user"),
  ).includes("Manual takeover fixture");
  if (explicit && last.role === "tool") {
    delta.content = result.includes("skipped")
      ? "Skipped safely."
      : "Incorrectly continued";
  } else if (explicit) {
    delta.tool_calls = [
      {
        index: 0,
        id: "call_" + randomUUID(),
        type: "function",
        function: {
          name: "browser_get_tab_content",
          arguments: JSON.stringify({ takeover: "user_requested" }),
        },
      },
    ];
  } else if (last.role === "user" || result.includes("returned")) {
    const name =
      last.role === "user" ? "browser_create" : "browser_get_tab_content";
    const args =
      last.role === "user"
        ? { url: "http://127.0.0.1:" + server.address().port + "/yomni" }
        : { instanceId: JSON.parse(last.content).instanceId };
    delta.tool_calls = [
      {
        index: 0,
        id: "call_" + randomUUID(),
        type: "function",
        function: { name, arguments: JSON.stringify(args) },
      },
    ];
  } else {
    if (!result.includes("Fixture workspace ready"))
      console.log(result.slice(0, 500));
    delta.content = result.includes("Fixture workspace ready")
      ? "Resumed in the same tab."
      : "Check failed";
  }
  const id = "chatcmpl-" + randomUUID();
  const chunk = (delta, finish_reason) =>
    `data: ${JSON.stringify({ id, model: body.model, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.end(
    chunk(delta, null) +
      chunk({}, delta.tool_calls ? "tool_calls" : "stop") +
      "data: [DONE]\n\n",
  );
}
