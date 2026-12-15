// Run in apps/desktop with a built external showcase (YOMNI_SHOWCASE_ROOT)
// and the local Claude Code executable (YOMNI_QA_CLI_BIN). --split exercises
// the native stage instead. --stage-only skips Claude for embedded stage checks.
// Model traffic is served exclusively by the loopback fixture below.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  writeFile,
  cp,
  appendFile,
  access,
} from "node:fs/promises";
import { delimiter, join, resolve } from "node:path";
import { _electron as electron, expect } from "@playwright/test";
import { parse, stringify } from "yaml";
import {
  nativeContributionCall,
  nativeServiceCall,
  workbenchPage,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
const host = process.cwd(),
  embedded = !process.argv.includes("--split");
const artifacts = join(host, "artifacts/desktop", "extensions-" + Date.now());
console.log(artifacts);
const workspace = join(artifacts, "workspace"),
  profile = join(artifacts, "profile");
const bin =
  process.env.YOMNI_QA_CLI_BIN ?? join(host, "artifacts/harness-cli/package");
const checkClaude = embedded && !process.argv.includes("--stage-only");
if (checkClaude) await access(join(bin, "claude.exe"));
const showcase = resolve(
  process.env.YOMNI_SHOWCASE_ROOT ?? "../../../external-plugins/yomni-showcase",
);
const plugins = await prepareBundledPlugins();
await mkdir(workspace, { recursive: true });
await writeFile(join(workspace, "brief.txt"), "STUDIO-READY-24");
const config = parse(await readFile("config/default.yml", "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
const configPath = join(artifacts, "config.yml");
await writeFile(configPath, stringify(config));
for (const file of ["package.json", "yomni-manifest.json", "dist", "LICENSE"])
  await cp(join(showcase, file), join(artifacts, "showcase", file), {
    recursive: true,
  });
const stage = join(artifacts, "test-stage"),
  id = "studio.scene",
  renderer = id + ".canvas";
await mkdir(join(stage, "dist/ui"), { recursive: true });
const binding = {
  id: renderer,
  target: { slot: "yomni.app-conversations.stage", version: 1 },
  content: { renderer },
};
await writeFile(
  join(stage, "package.json"),
  JSON.stringify({
    name: "studio-scene",
    type: "commonjs",
    version: "1.0.0",
    description: "Offline stage",
    exports: "./dist/index.cjs",
    yomni: {
      id,
      apiVersion: 1,
      runtime: "node",
      manifest: "./yomni-manifest.json",
    },
  }),
);
await writeFile(
  join(stage, "yomni-manifest.json"),
  JSON.stringify({
    title: "Studio scene",
    permissions: [],
    frontends: { scene: { root: "dist/ui", entry: "index.html" } },
    declarations: { consumes: { slots: [binding] } },
  }),
);
await writeFile(
  join(stage, "dist/index.cjs"),
  "exports.activate=()=>({slotContributions:[" +
    JSON.stringify(binding) +
    '],renderers:[{id:"' +
    renderer +
    '",requiredPermissions:[],stage:{title:"Studio",embedded:' +
    embedded +
    '},frontend:"scene",async render(){return {title:"Studio",children:[]}}}]})',
);
await writeFile(join(stage, "dist/ui/index.html"), scene());
const errors = [],
  requests = [];
const server = createServer((req, res) =>
  respond(req, res).catch((e) => {
    errors.push(e.message);
    res.writeHead(500).end();
  }),
);
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const url = "http://127.0.0.1:" + server.address().port;
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([k]) =>
      !/^(ANTHROPIC|CLAUDE|OPENAI|YOMNI|AWS_|GOOGLE_|ELECTRON_RUN_AS_NODE|ALL_PROXY|HTTP_PROXY|HTTPS_PROXY|NO_PROXY)/i.test(
        k,
      ),
  ),
);
const key = Object.keys(env).find((k) => /^path$/i.test(k));
Object.assign(env, {
  [key]: bin + delimiter + env[key],
  HOME: profile,
  USERPROFILE: profile,
  CLAUDE_CONFIG_DIR: join(profile, "claude"),
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  DISABLE_AUTOUPDATER: "1",
  ANTHROPIC_BASE_URL: url,
  ANTHROPIC_API_KEY: "local-only-test",
  HTTP_PROXY: "http://127.0.0.1:9",
  HTTPS_PROXY: "http://127.0.0.1:9",
  NO_PROXY: "127.0.0.1,localhost",
  YOMNI_DATA_DIR: profile,
  YOMNI_TEST_DATA: profile,
  YOMNI_DEFAULT_CONFIG: configPath,
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
});
let page, app;
try {
  app = await electron.launch({
    args: ["--disable-gpu", join(host, "tests/desktop/bootstrap.mjs")],
    env,
    cwd: host,
    timeout: 45000,
  });
  app
    .process()
    .stderr.on(
      "data",
      (chunk) => void appendFile(join(artifacts, "stderr.log"), chunk),
    );
  page = await workbenchPage(app);
  page.setDefaultTimeout(8500);
  page.on("pageerror", (e) => errors.push(e.message));
  const call = (alias, method, input = {}) =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      alias,
      method,
      input,
    );
  const write = (method, ...args) => call("workflowWrite", method, { args });
  const capture = async (name) => {
    await page.waitForTimeout(600);
    await page.screenshot({
      path: join(artifacts, name + ".png"),
      animations: "disabled",
    });
  };
  const editor = ".composer :is(textarea,.composer-rich-input):visible";
  await expect(page.locator(editor).last()).toBeVisible({ timeout: 30000 });
  await resizeNativeWorkbench(app, page, 1220, 860);
  const model = "claude-sonnet-4-6";
  const connection = await call("modelOperations", "save", {
    name: "Offline Studio",
    protocol: "openai-chat",
    baseUrl: url + "/v1",
    apiKey: "isolated-test",
    models: [model],
    defaultModel: model,
    enabled: true,
  });
  await call("projectOperations", "importDirectory", {
    path: workspace,
    displayName: "Studio",
  });
  const project = (await call("projects", "list")).items.find(
    (p) => p.path === workspace,
  );
  await call("toolsManagement", "setApprovalMode", {
    projectId: project.id,
    access: "review",
  });
  await page.reload();
  await expect(page.locator(editor).last()).toBeVisible({ timeout: 30000 });
  async function open(title, harness) {
    const session = await write("create", project.id);
    await write(
      "appendMessage",
      session.id,
      {
        id: randomUUID(),
        createdAt: new Date().toISOString(),
        role: "user",
        content: "Studio review",
      },
      project.id,
    );
    await write(
      "appendMessage",
      session.id,
      {
        id: randomUUID(),
        createdAt: new Date().toISOString(),
        role: "assistant",
        phase: "final_answer",
        content: "Ready for review.",
      },
      project.id,
    );
    await write("update", session.id, { title });
    if (title === "Showcase") {
      const toolCallId = randomUUID();
      await write(
        "appendMessage",
        session.id,
        {
          id: randomUUID(),
          createdAt: new Date().toISOString(),
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: toolCallId,
              name: "studio_check",
              title: "Check layout",
              input: { hidden: "private-argument" },
            },
          ],
        },
        project.id,
      );
      await write(
        "appendMessage",
        session.id,
        {
          id: randomUUID(),
          createdAt: new Date().toISOString(),
          role: "tool",
          toolCallId,
          outcome: "failed",
          content: "private-output",
        },
        project.id,
      );
    }
    await page.evaluate(
      ({ key, value }) => localStorage.setItem(key, JSON.stringify(value)),
      {
        key:
          "yomni.conversation.model.v1:" +
          encodeURIComponent(project.id) +
          ":" +
          encodeURIComponent(session.id),
        value: {
          profileId: connection.id,
          model,
          reasoningEffort: "none",
          harness,
        },
      },
    );
    await page.mouse.move(900, 180);
    await page.reload();
    await expect(page.locator(editor).last()).toBeVisible({ timeout: 18000 });
    const sessionRow = page
      .locator(
        '.app-sidebar [data-sidebar-session="' + session.id + '"]:visible',
      )
      .last();
    const pane = page.locator(
      '.conversation-pane[data-conversation-id="' +
        session.id +
        '"][data-conversation-visible=true]',
    );
    await expect(async () => {
      if (!(await pane.isVisible())) await sessionRow.click({ timeout: 2200 });
      await page.mouse.move(900, 180);
      await expect(pane.locator(editor).last()).toBeVisible({ timeout: 2500 });
    }).toPass({ timeout: 18000 });
    console.log(
      title,
      "stage toggles",
      await pane.locator(".stage-toggle").count(),
    );
    return pane;
  }
  async function send(pane, text) {
    const input = pane.locator(editor).last();
    await input.fill(text);
    await input.press("Enter");
  }
  async function expand(turn, pluginTurn) {
    for (const selector of [
      ".yomni-agent-activity-toggle",
      ".yomni-agent-tool-group-toggle",
      ".yomni-tool-execution-summary",
    ]) {
      const element =
        selector === ".yomni-tool-execution-summary" && pluginTurn
          ? turn
              .getByRole("button", { name: /能力演示工具|Showcase tool/ })
              .last()
          : turn.locator(selector).last();
      await expect(element).toBeVisible();
      if ((await element.getAttribute("aria-expanded")) !== "true")
        await element.click();
    }
  }
  if (checkClaude) {
    const pane = await open("Claude Code", "yomni.model-cli.claude-runtime");
    await send(pane, "Read the design brief.");
    const turn = pane.locator(".conversation-turn").last();
    await expect(
      turn.getByText("Brief verified.", { exact: true }),
    ).toBeVisible({ timeout: 30000 });
    await expand(turn);
    await expect(turn).toContainText(/Claude Code (原生|native)/i);
    await expect(turn).toContainText("STUDIO-READY-24");
    await capture("claude");
    console.log("Claude", await turn.innerText());
  }
  for (const [owner, path] of [
    ["yomni.showcase", join(artifacts, "showcase")],
    [id, stage],
  ]) {
    await page.waitForTimeout(1800);
    await call("pluginManagement", "importDirectory", { path });
    const { token } = await call("pluginManagement", "prepareEnable", {
      id: owner,
      enabled: true,
    });
    await call("pluginManagement", "setEnabled", {
      id: owner,
      enabled: true,
      token,
    });
    console.log("Enabled", owner);
  }
  const inventory = await nativeServiceCall(page, "pluginCatalog", "list");
  await writeFile(
    join(artifacts, "inventory.json"),
    JSON.stringify(
      inventory.plugins.filter((p) =>
        /studio.scene|showcase/.test(JSON.stringify(p)),
      ),
      null,
      2,
    ),
  );
  for (const owner of ["yomni.showcase", id]) {
    const plugin = inventory.plugins.find((p) => p.manifest.id === owner);
    assert.equal(plugin?.origin, "installed");
    assert.equal(plugin.state, "active", plugin.error);
  }
  const main = await open("Showcase", "yomni.default-agent.runtime");
  await send(main, "Read the plugin counter.");
  const approval = page.locator(".yomni-agent-tool-approval:visible").first();
  await expect(approval).toContainText(/查询演示状态|Showcase state/i, {
    timeout: 14000,
  });
  await approval
    .getByRole("button", { name: /^(Allow once|允许一次)$/ })
    .click();
  const turn = main.locator(".conversation-turn").last();
  await expect(
    turn.getByText("Counter verified.", { exact: true }),
  ).toBeVisible({ timeout: 16000 });
  await expect(turn.locator(".yomni-agent-activity")).toHaveAttribute(
    "data-status",
    "complete",
  );
  await expect(turn.locator(".yomni-agent-activity-toggle")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expand(turn, true);
  await turn
    .getByTestId("showcase-tool-result")
    .evaluate((x) => x.scrollIntoView({ block: "center" }));
  await capture("plugin");
  const toggle = turn
    .getByRole("button", { name: /能力演示工具|Showcase tool/ })
    .last();
  await toggle.click();
  // Animated disclosure keeps its children mounted while clipping the body.
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(turn.getByTestId("showcase-tool-result")).not.toBeInViewport();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(turn.getByTestId("showcase-tool-result")).toBeInViewport();
  await expect(
    turn.locator("[data-testid=showcase-tool-result] strong"),
  ).toContainText("0");
  console.log("plugin", await turn.innerText());
  console.log("stage", await page.locator(".stage-toggle").count());
  await page.locator(".stage-toggle:visible").first().click();
  const surface = main
    .frameLocator(".embedded-stage-region iframe")
    .locator("body");
  await capture("stage");
  console.log(
    "stage",
    page.frames().map((f) => f.url().split(":")[0]),
    await main.innerText(),
  );
  if (!embedded) {
    const transcript = main.locator(".conversation-stage-transcript");
    await expect(transcript).toBeVisible();
    const record = transcript.locator(".conversation-turn").last();
    await expand(record, true);
    await expect(record.getByTestId("showcase-tool-result")).toBeVisible();
    await record
      .getByTestId("showcase-tool-result")
      .evaluate((x) => x.scrollIntoView({ block: "center" }));
    await capture("split");
    const native = await app.evaluate(async ({ BrowserWindow }) => {
      for (const win of BrowserWindow.getAllWindows()) {
        for (const view of win.contentView.children) {
          if (
            view.webContents?.getTitle() === "Studio Landscape" &&
            view.getVisible()
          )
            return {
              bounds: view.getBounds(),
              png: (await view.webContents.capturePage())
                .toPNG()
                .toString("base64"),
            };
        }
      }
    });
    assert.ok(native?.bounds.height > 130);
    console.log("native", native.bounds);
    await writeFile(
      join(artifacts, "native.png"),
      Buffer.from(native.png, "base64"),
    );
    await transcript.locator("summary").first().click();
  } else {
    await expect(surface).toContainText(
      /失败 · Check layout|Failed · Check layout/,
    );
    await expect(surface).not.toContainText("private-");
    assert.ok(
      (await main.locator(".stage-surface iframe").boundingBox()).height > 400,
    );
    const collapse = main.locator(".stage-composer-handle button").first();
    await main.locator(editor).last().fill("Keep this draft");
    await collapse.click();
    await expect(main.locator(editor)).toHaveCount(0);
    await capture("collapsed");
    await collapse.click();
    await expect
      .poll(() =>
        main
          .locator(editor)
          .last()
          .evaluate((el) => el.value ?? el.innerText),
      )
      .toContain("Keep this draft");
    await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
    await resizeNativeWorkbench(app, page, 940, 765);
    await expect(surface).toHaveAttribute("data-theme", "dark");
    await capture("dark");
  }
  await send(main, "Ask for review.");
  const question = main.locator(
    ".yomni-question-interaction[data-status=waiting]",
  );
  await expect(question).toBeVisible({ timeout: 12000 });
  if (embedded) await expect(surface).toHaveAttribute("data-phase", "waiting");
  await capture("question");
  await question.getByRole("radio").filter({ hasText: "Keep changes" }).click();
  await question
    .getByRole("button", { name: /Submit answers|提交回答/ })
    .click();
  await expect(
    embedded ? surface : main.locator(".conversation-stage-transcript"),
  ).toContainText("Answer recorded.", { timeout: 16000 });
  await capture("answered");
  if (!embedded)
    await main.locator(".conversation-stage-transcript > summary").click();
  await send(main, "Read the plugin counter.");
  await expect(approval).toContainText(/查询演示状态|Showcase state/i, {
    timeout: 14000,
  });
  await approval
    .getByRole("button", { name: /^(Allow once|允许一次)$/ })
    .scrollIntoViewIfNeeded();
  if (embedded) await expect(surface).toHaveAttribute("data-phase", "waiting");
  await capture("stage-approval");
  await approval
    .getByRole("button", { name: /^(Allow once|允许一次)$/ })
    .click();
  await expect
    .poll(() => requests.filter((x) => x.counter).length, { timeout: 13000 })
    .toBe(2);
  await expect(approval).toBeHidden();
  await page.waitForTimeout(700);
  await main.locator(".stage-toggle").click();
  await expect(main.getByText("Answer recorded.", { exact: true })).toHaveCount(
    1,
  );
  await expect(
    main.getByText("Counter verified.", { exact: true }),
  ).toHaveCount(2);
  await capture("returned");
  assert.deepEqual(errors, []);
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
  console.error(errors);
  throw error;
} finally {
  server.close();
  await app?.close();
}

async function respond(req, res) {
  let raw = "";
  for await (const c of req) raw += c;
  const body = JSON.parse(raw || "{}");
  const tools = body.tools?.map((t) => t.function?.name) ?? [];
  const last = body.messages?.at(-1),
    text = JSON.stringify(last ?? "");
  const tool = last?.role === "tool";
  console.log("Local response", req.url, last?.role);
  requests.push({
    counter: tool && text.includes("counter") && text.includes("startedAt"),
  });
  const delta = { role: "assistant" };
  if (text.includes("Read the design brief.") && tools.includes("Read")) {
    delta.tool_calls = [
      {
        id: "toolu_studio",
        index: 0,
        type: "function",
        function: {
          name: "Read",
          arguments: JSON.stringify({
            file_path: join(workspace, "brief.txt"),
          }),
        },
      },
    ];
  } else if (text.includes("Read the plugin counter.") && !tool) {
    delta.tool_calls = [
      {
        id: "call_counter_" + requests.length,
        index: 0,
        type: "function",
        function: {
          name: "yomni_tool_search",
          arguments: JSON.stringify({ query: "showcase_state" }),
        },
      },
    ];
  } else if (
    tool &&
    body.messages.at(-2)?.tool_calls?.[0]?.function.name === "yomni_tool_search"
  ) {
    delta.tool_calls = [
      {
        id: "call_showcase_" + requests.length,
        index: 0,
        type: "function",
        function: {
          name: "yomni_tool_call",
          arguments: JSON.stringify({ tool: "showcase_state", input: {} }),
        },
      },
    ];
  } else if (text.includes("Ask for review.") && !tool)
    delta.tool_calls = [
      {
        id: "call_review",
        index: 0,
        type: "function",
        function: {
          name: "ask_user_question",
          arguments: JSON.stringify({
            questions: [
              {
                id: "review",
                title: "How should we proceed?",
                options: ["Keep changes", "Review again"],
                allowOther: false,
              },
            ],
          }),
        },
      },
    ];
  else
    delta.content = text.includes("Keep changes")
      ? "Answer recorded."
      : text.includes("STUDIO-READY-24")
        ? "Brief verified."
        : "Counter verified.";
  const id = "chatcmpl-" + randomUUID();
  const chunk = (delta, finish_reason) =>
    "data: " +
    JSON.stringify({
      id,
      model: body.model,
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta, finish_reason }],
    }) +
    "\n\n";
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(
    chunk(delta, null) +
      chunk({}, delta.tool_calls ? "tool_calls" : "stop") +
      "data: [DONE]\n\n",
  );
}
function scene() {
  return `<!doctype html><html lang="en"><title>Studio Landscape</title><meta charset=utf-8><style>
body{height:100vh;margin:0;background:linear-gradient(155deg,#cad5f3,#ffebd7 59%,#ffcbc1);color:#262947;font:14px/1.65 system-ui;--ridge:#56679c;overflow:hidden}
body[data-theme=dark]{background:linear-gradient(168deg,#151937,#494374 57%,#c87a87);color:#f5f4ff;--ridge:#121633}
svg{position:absolute;width:100%;height:100%;color:var(--ridge)}
main{position:relative;padding:clamp(20px,7vh,68px) 7vw}
small{letter-spacing:.19em;font-size:10px;font-weight:600;opacity:.76}
h1{font:italic clamp(34px,7vh,55px)/1.1 Georgia;margin:10px 0 18px}
p{margin:3px 0}section{display:grid;gap:4px;font-size:12px;opacity:.8}button{border:1px solid currentColor;border-radius:17px;padding:5px 12px;color:inherit;cursor:pointer;background:transparent;position:absolute;top:24px;right:24px}
</style>
<svg viewBox="0 0 1000 600" preserveAspectRatio="none">
<defs><linearGradient id="shade" x2="0" y2="1"><stop stop-color="currentColor"/><stop offset="1" stop-color="currentColor" stop-opacity=".45"/></linearGradient></defs>
<g fill="url(#shade)"><path opacity=".28" d="M0 338Q150 218 270 301T539 267L680 234L778 172L835 188L930 150L1000 126V600H0Z"/>
<path opacity=".54" d="M0 404Q110 331 254 365T530 321Q620 301 720 268T1000 211V600H0Z"/>
<path opacity=".8" d="M0 347Q116 326 296 403T595 408Q753 322 808 345T1000 287V600H0Z"/>
<path d="M0 505Q296 445 536 468T1000 377V600H0Z"/></g></svg>
<div style="position:absolute;top:14%;right:22%;width:16vmin;aspect-ratio:1;border-radius:50%;background:#fff6df;box-shadow:0 0 72px #fff2c6"></div>
<main><small>STUDIO　 /　 01</small><h1>Stillwater</h1><section></section><p></p></main>
<script>
addEventListener('message',({data})=>{if(data?.type==='stage:presentation'){
document.body.dataset.phase=data.state.phase;
document.body.dataset.theme=data.state.theme;
document.querySelector('section').replaceChildren(...data.activity.filter(x=>x.kind==='tool').slice(-3).map(x=>{const line=document.createElement('div');line.textContent=x.text;return line}));
document.querySelector('p').textContent=data.results.at(-1)?.text||'';
}});
parent.postMessage({type:'stage:ready'},'*')
</script></html>`;
}
