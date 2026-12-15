import { _electron as electron, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { isDeepStrictEqual, promisify } from "node:util";
import { basename, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  prepareAccount,
  workbenchPage,
  nativeContributionCall,
} from "./native-services.mjs";
import { createCases } from "./all-tools-cases.mjs";

// Run from any directory. No user profile, external model, or mutable plugin root is used.
const desktop = fileURLToPath(new URL("../../", import.meta.url));
const artifacts = resolve(
  (process.env.YOMNI_ALL_TOOLS_ARTIFACTS ??
    process.env.YOMNI_ALL_TOOLS_ARTIFACTS) ||
    join(desktop, "artifacts/desktop", `all-tools-${Date.now()}`),
);
const profile = join(artifacts, "profile");
const workspace = join(artifacts, "workspace");
let plugins =
  (process.env.YOMNI_E2E_PLUGINS ?? process.env.YOMNI_E2E_PLUGINS) &&
  resolve(process.env.YOMNI_E2E_PLUGINS ?? process.env.YOMNI_E2E_PLUGINS);
const hostOut = resolve(
  (process.env.YOMNI_E2E_HOST_OUT ?? process.env.YOMNI_E2E_HOST_OUT) ||
    join(desktop, "out"),
);
const timeout = Number(
  (process.env.YOMNI_ALL_TOOLS_TIMEOUT_MS ??
    process.env.YOMNI_ALL_TOOLS_TIMEOUT_MS) ||
    45000,
);
const focusedBrowser =
  (process.env.YOMNI_ALL_TOOLS_FOCUSED_BROWSER ??
    process.env.YOMNI_ALL_TOOLS_FOCUSED_BROWSER) === "1";
const requestedCases = process.env.YOMNI_ALL_TOOLS_CASES?.split(",")
  .map((value) => value.trim())
  .filter(Boolean);
if (!plugins) {
  const lock = JSON.parse(
    await readFile(join(desktop, "plugin-packages/lock.json"), "utf8"),
  );
  const missing = [];
  for (const item of lock.plugins) {
    try {
      await access(join(desktop, "plugin-packages", item.package));
    } catch {
      missing.push(item.package);
    }
  }
  if (missing.length)
    throw new Error(
      `Bundled archives are missing; first run npm run build:plugins. Missing: ${missing.join(", ")}`,
    );
  const { prepareBundledPlugins } = await import(
    "../../../../tools/bundled-plugins.mjs"
  );
  plugins = await prepareBundledPlugins();
}
if (!Number.isSafeInteger(timeout) || timeout < 1000)
  throw new Error("Invalid test watchdog timeout");
await mkdir(profile, { recursive: true });
await mkdir(workspace, { recursive: true });
const result = {
  artifacts,
  profile,
  workspace,
  plugins,
  hostOut,
  scope:
    "Fresh local account, imported artifact workspace, ordinary default-agent/runs/tool executor and persisted conversations",
  model:
    "Loopback deterministic SSE fixture; timings are functional-test timings, not vendor model performance",
  approval:
    "Full only in this isolated profile; provider/role/permission/lifecycle checks remain active",
  requests: [],
  childRequests: [],
  cases: [],
  coverage: [],
  pageErrors: [],
  consoleErrors: [],
  consoleDetails: [],
  screenshots: [],
  passed: false,
  executionEntry: focusedBrowser
    ? "Real composer input and Send click; no pre-created conversation or model ready gate"
    : "Public run API with the existing visible-conversation fixture gate",
};
const logs = [];
const runFile = promisify(execFile);
let app, child, page, active, server, cases, context;
let serviceScope = {};
const parse = (value) => {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
};
const errorText = (error) => error?.stack || String(error);
const save = () =>
  writeFile(join(artifacts, "result.json"), JSON.stringify(result, null, 2));
function artifactSummary(value) {
  const cell = (text) =>
    String(text ?? "—")
      .split(/\r?\n/)[0]
      .replaceAll("|", "\\|")
      .slice(0, 220);
  const status = (name) =>
    ({
      passed: "通过",
      failed: "失败",
      blocked: "未验证",
      "coverage-gap": "缺少用例",
      "expected-rejection": "按预期拒绝",
      unconfirmed: "自动关联未确认",
      "not-tested": "未检查",
    })[name] ||
    name ||
    "未检查";
  const times = (items) =>
    (items || [])
      .filter(Number.isFinite)
      .map((ms) => Math.round(ms))
      .join("、") || "—";
  const counts = value.coverage.reduce(
    (all, row) => ({ ...all, [row.status]: (all[row.status] || 0) + 1 }),
    {},
  );
  const lines = [
    "# 工具验收结果",
    "",
    `范围：${value.scopeLimited ? `局部筛选（${(value.filter || []).join("、")}）；未选择的工具不算通过。` : "全量清单；缺条件的工具仍列为未验证。"}`,
    ...(value.browserAccess
      ? [
          "执行入口：真实输入框填写并点击发送；不预建会话，不人为等待模型首个工具调用。",
          ...value.browserAccess.snapshots.map(
            (snapshot) =>
              `浏览器依赖${snapshot.dependencyEnabled ? "恢复" : "关闭"}：${snapshot.plugins
                .filter((plugin) => plugin.id !== "yomni.desktop-data-client")
                .map(
                  (plugin) =>
                    `${plugin.id} ${plugin.effectiveEnabled ? "实际可用" : "实际不可用"}`,
                )
                .join(
                  "，",
                )}；原因：${cell(snapshot.diagnostics.join("；") || "无阻断诊断")}。工具 enabled 仅记录用户偏好。`,
          ),
        ]
      : []),
    `运行检查：${value.passed ? "通过" : "未全部通过，见下表与原始日志"}。allToolsPassed：${Boolean(value.allToolsPassed)}（有效执行与卡片检查全部通过才为 true）。`,
    ...(value.browserAccess
      ? [
          `局部浏览器验收：${value.passed ? "通过" : "未通过"}；此结果不代表 ${value.coverage.length} 项工具全部通过，未选择的工具仍为未验证。`,
        ]
      : []),
    `工具共 ${value.coverage.length} 项：${
      Object.entries(counts)
        .map(([name, count]) => `${status(name)} ${count}`)
        .join("，") || "尚无结果"
    }。`,
    "",
    "工具耗时来自公共执行事件，未取得计时记为 —；场景总耗时包含准备、界面等待和截图。这是受控验收耗时，不代表联网模型速度。卡片自动关联未确认不等于产品渲染故障。",
    "",
    "## 逐工具结果",
    "",
    "| 工具 | 执行状态 | 有效 / 已记录调用 | 逐次执行耗时（ms） | 卡片检查 | 原因 |",
    "| --- | --- | --- | --- | --- | --- |",
    ...value.coverage.map(
      (row) =>
        `| ${cell(row.tool)} | ${status(row.status)} | ${row.validExecutionCount || 0} / ${row.executionCount || 0} | ${times(row.publicExecutionMs)} | ${status(row.rendering)} | ${cell(row.reason)} |`,
    ),
    "",
    "## 场景结果",
    "",
    "| 场景 | 状态 | 总耗时（ms） | 卡片检查 | 原因 |",
    "| --- | --- | --- | --- | --- |",
    ...value.cases.map(
      (row) =>
        `| ${cell(row.id)} | ${status(row.status)} | ${times([row.elapsedMs])} | ${status(row.renderingStatus)} | ${cell(row.reason || row.failure || row.interactionFailure)} |`,
    ),
    "",
    "## 基础设施调用（不计入业务工具分母）",
    "",
    "| 入口 | 已完成调用 | 断言通过 | 断言失败 |",
    "| --- | --- | --- | --- |",
    ...(value.infrastructure || []).map(
      (row) =>
        `| ${cell(row.tool)} | ${row.calls} | ${row.passedAssertions} | ${row.failedAssertions} |`,
    ),
    "",
    `页面错误 ${value.pageErrors.length}；宿主处理错误 ${(value.handlerErrors || []).length}；正常退出：${value.shutdown?.graceful ? "是" : "未确认"}${Number.isFinite(value.shutdown?.elapsedMs) ? `（${Math.round(value.shutdown.elapsedMs)} ms）` : ""}。`,
    value.failure ? `运行错误：${cell(value.failure)}` : "",
    "",
    "原始证据：[result.json](./result.json)、[host.log](./host.log)；逐场景会话与截图保存在同一目录。",
    "",
  ];
  return lines.join("\n");
}
const stepContext = () => ({
  ...context,
  state: active.state,
  results: active.state.results,
  case: active.spec,
});

function send(response, delta, finishReason = "stop") {
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  response.write(
    `data: ${JSON.stringify({ id: "all-tools-fixture", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`,
  );
  response.end(
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: finishReason }] })}\n\ndata: [DONE]\n\n`,
  );
}

async function modelRequest(request, response) {
  if (request.method === "GET" && request.url?.endsWith("/models")) {
    response.setHeader("Content-Type", "application/json");
    return response.end(
      JSON.stringify({ data: [{ id: "all-tools-fixture" }] }),
    );
  }
  if (!request.url?.includes("/chat/completions")) {
    if (context?.serve && (await context.serve(request, response))) return;
    if (request.url?.split("?")[0] === "/favicon.ico") {
      response.writeHead(204);
      return response.end();
    }
    if (
      ["/browser-a", "/browser-b", "/web-fixture"].includes(
        request.url?.split("?")[0],
      )
    ) {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return response.end(
        `<!doctype html><meta charset="utf-8"><title>All tools local fixture</title><h1>ALL_TOOLS_LOCAL_PAGE</h1><label>Name<input id="name"></label><button id="apply" onclick="document.getElementById('result').textContent=document.getElementById('name').value">Apply</button><p id="result">READY</p><label>Choice<select id="choice"><option value="a">A</option><option value="b">B</option></select></label><input id="upload" type="file"><span id="hover">Hover fixture</span><a href="/browser-b">Next fixture</a>`,
      );
    }
    response.writeHead(404);
    return response.end("Unknown local fixture route");
  }
  let raw = "";
  for await (const chunk of request) raw += chunk;
  const body = JSON.parse(raw);
  const userText = (item) =>
    typeof item?.content === "string"
      ? item.content
      : Array.isArray(item?.content)
        ? item.content.map((part) => part.text || "").join("\n")
        : "";
  // The OpenAI adapter appends this synthetic user image block after image tool results.
  // It is not a new child task and must not hide the current root user marker.
  const user = body.messages?.findLast(
    (item) =>
      item.role === "user" &&
      !userText(item).startsWith("Attached image(s) from tool result:") &&
      !userText(item).startsWith("[Subagent report:"),
  );
  const content = userText(user);
  const marker = active && `YOMNI_ALL_TOOLS_CASE:${active.spec.id}`;
  const row = {
    at: Date.now(),
    model: body.model,
    bytes: Buffer.byteLength(raw),
    messages: body.messages?.length,
    tools: body.tools?.length,
    payloadSha256: createHash("sha256").update(raw).digest("hex"),
  };
  // Delegation/workflow subrequests cannot advance the root case's deterministic queue.
  if (!marker || !content?.startsWith(marker)) {
    result.childRequests.push(row);
    return send(response, { content: "ALL_TOOLS_CHILD_OK" });
  }
  active.row.requests.push(row);
  result.requests.push({ case: active.spec.id, ...row });
  // Start persists the user message before the visible conversation is attached.
  // Hold the first reply until that real UI has completed its normal navigation.
  if (!focusedBrowser) await active.ready;
  if (active.pending) {
    const message = body.messages.findLast(
      (item) =>
        item.role === "tool" && item.tool_call_id === active.pending.callId,
    );
    if (!message)
      throw new Error(`No result for issued call ${active.pending.callId}`);
    const pending = active.pending;
    const observed = {
      tool: pending.step.tool,
      input: pending.input,
      callId: pending.callId,
      wireName: pending.wireName,
      sentAt: pending.sentAt,
      receivedAt: Date.now(),
      content: message.content,
      value: parse(message.content),
      discovery: pending.discovery,
      infrastructure: pending.step.infrastructure === true,
    };
    pending.observed = observed;
    if (!pending.discovery) {
      await page.waitForFunction(
        (callId) =>
          globalThis.__allTools.events.some(
            ({ event }) =>
              event.type === "tool.finished" &&
              event.message.toolCallId === callId,
          ),
        pending.callId,
        { timeout: 5000 },
      );
      const finished = await page.evaluate(
        (callId) =>
          globalThis.__allTools.events.findLast(
            ({ event }) =>
              event.type === "tool.finished" &&
              event.message.toolCallId === callId,
          )?.event.message,
        pending.callId,
      );
      if (finished?.images?.length) {
        observed.images = finished.images;
        observed.value = {
          ...(observed.value && typeof observed.value === "object"
            ? observed.value
            : { content: observed.value }),
          images: finished.images,
        };
      }
    }
    active.row.calls.push(observed);
    active.pending = undefined;
    if (!pending.discovery) {
      active.state.results.push(observed);
      try {
        const blocked = pending.step.blockedOnError?.(observed.value);
        if (blocked)
          throw Object.assign(new Error(blocked), { name: "CaseBlockedError" });
        if (typeof pending.step.assert !== "function")
          throw new Error(
            `Missing business assertion for ${pending.step.tool}`,
          );
        await pending.step.assert(observed.value, stepContext());
        observed.status = pending.step.expectedError
          ? "expected-error"
          : "passed";
      } catch (error) {
        if (error?.name === "CaseBlockedError") {
          observed.status = "blocked";
          observed.reason = error.message;
          active.row.blockedReason = error.message;
        } else {
          observed.status = "failed";
          observed.failure = errorText(error);
          active.row.failure ??= observed.failure;
        }
      }
      active.index++;
    } else {
      const tools = observed.value?.tools;
      if (
        !Array.isArray(tools) ||
        !tools.some((tool) => tool.name === pending.step.tool)
      ) {
        active.row.failure = `Tool discovery did not expose ${pending.step.tool}`;
      } else active.discovered.add(pending.step.tool);
    }
  }
  if (
    active.row.failure ||
    active.row.blockedReason ||
    active.index >= active.spec.steps.length
  ) {
    active.modelDone = true;
    return send(response, { content: `ALL_TOOLS_CASE_DONE:${active.spec.id}` });
  }
  const step = active.spec.steps[active.index];
  try {
    if (active.beforeIndex !== active.index) {
      await step.before?.(stepContext());
      active.beforeIndex = active.index;
    }
  } catch (error) {
    if (error?.name === "CaseBlockedError")
      active.row.blockedReason = error.message;
    else active.row.failure = errorText(error);
    return send(response, { content: `ALL_TOOLS_CASE_DONE:${active.spec.id}` });
  }
  const names = new Set((body.tools || []).map((tool) => tool.function?.name));
  if (step.direct)
    assert(
      names.has(step.tool),
      `The actual model request must expose resident ${step.tool}`,
    );
  const input =
    typeof step.input === "function"
      ? await step.input(stepContext())
      : step.input;
  let wireName = step.tool,
    wireInput = input,
    discovery = false;
  if (!names.has(step.tool)) {
    if (!active.discovered.has(step.tool)) {
      assert(
        names.has("yomni_tool_search"),
        "The model request has no public discovery tool",
      );
      wireName = "yomni_tool_search";
      wireInput = { query: step.tool };
      discovery = true;
    } else {
      assert(
        names.has("yomni_tool_call"),
        "The model request has no public on-demand call tool",
      );
      wireName = "yomni_tool_call";
      wireInput = { tool: step.tool, input };
    }
  }
  const callId = `all-${active.spec.id}-${active.index}-${discovery ? "find" : "run"}`;
  active.pending = {
    step,
    input,
    wireName,
    discovery,
    callId,
    sentAt: Date.now(),
  };
  active.row.issued.push({
    tool: step.tool,
    input,
    wireName,
    discovery,
    callId,
    sentAt: active.pending.sentAt,
    infrastructure: step.infrastructure === true,
  });
  send(
    response,
    {
      tool_calls: [
        {
          index: 0,
          id: callId,
          type: "function",
          function: { name: wireName, arguments: JSON.stringify(wireInput) },
        },
      ],
    },
    "tool_calls",
  );
}

async function call(alias, method, input = {}) {
  return page.evaluate(
    ({ alias, method, input, scope }) =>
      globalThis.__allTools.call({
        operation: "call",
        alias,
        method,
        input,
        scope,
      }),
    { alias, method, input, scope: serviceScope },
  );
}

async function openTransport() {
  await page.evaluate(async () => {
    const previous = globalThis.__allTools;
    if (previous) {
      try {
        await previous.call({ operation: "close", id: previous.channel });
      } finally {
        await previous.root({ operation: "dispose", mount: previous.mount });
      }
    }
    const slot = "yomni.app-shell.workspace";
    const root = (request) =>
      globalThis.yomniPlatform.ui.slotCall({ slot, locale: "en", request });
    const mount = await root({ operation: "mount", slot, context: {} });
    const contribution = mount.snapshot.contributions.find(
      (item) => item.owner === "yomni.app-conversations",
    );
    if (!contribution)
      throw new Error(
        "The real conversation workspace contribution is unavailable",
      );
    const call = (request) =>
      root({
        operation: "service",
        mount: mount.id,
        handle: contribution.handle,
        request,
      });
    const state = (globalThis.__allTools = {
      mount: mount.id,
      handle: contribution.handle,
      events: [],
      call,
      root,
    });
    const channel = await call({
      operation: "open",
      alias: "runsQuery",
      method: "event",
      kind: "subscription",
      input: {},
    });
    state.channel = channel.id;
    void (async () => {
      while (true) {
        const chunk = await call({ operation: "next", id: channel.id });
        if (chunk.done) break;
        state.events.push({ at: Date.now(), event: chunk.value });
      }
    })().catch((error) => {
      state.eventError = {
        name: error.name,
        code: error.code,
        message: error.message,
      };
    });
  });
}

async function openCard(summary, name) {
  await summary.scrollIntoViewIfNeeded();
  const controls = await summary.getAttribute("aria-controls");
  assert(controls, "A tool summary must name its result pane");
  const alreadyExpanded =
    (await summary.getAttribute("aria-expanded")) === "true";
  await summary.evaluate(
    (element, { controls, alreadyExpanded }) => {
      const state = (globalThis.__allToolsCard = {
        clickAt: null,
        readyAt: null,
      });
      const ready = () => {
        const pane = document.getElementById(controls);
        if (
          (!alreadyExpanded && state.clickAt === null) ||
          state.readyAt !== null
        )
          return;
        const body = pane?.querySelector(".yomni-tool-execution-body");
        const failed =
          element.closest("[data-state='failed']") ||
          body?.querySelector("[role='alert'],.tool-failure");
        if (
          !failed &&
          body?.getBoundingClientRect().height > 0 &&
          (body.textContent.trim().length ||
            body.querySelector("img,canvas,iframe,textarea,input"))
        )
          state.readyAt = performance.now();
      };
      const clicked = () => {
        state.clickAt ??= performance.now();
        ready();
      };
      element.addEventListener("click", clicked);
      const observer = new MutationObserver(ready);
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
      });
      state.close = () => {
        observer.disconnect();
        element.removeEventListener("click", clicked);
      };
      ready();
    },
    { controls, alreadyExpanded },
  );
  const started = performance.now();
  try {
    if (!alreadyExpanded) await summary.click();
    await page.waitForFunction(
      () => globalThis.__allToolsCard?.readyAt !== null,
      null,
      { timeout: 10000 },
    );
    const measurement = await page.evaluate((id) => {
      const state = globalThis.__allToolsCard;
      return {
        paneId: id,
        actualClickToReadyMs:
          state.clickAt === null ? null : state.readyAt - state.clickAt,
        text: document.getElementById(id)?.textContent.slice(0, 1000),
      };
    }, controls);
    const stable = await page.evaluate(
      (id) =>
        new Promise((done, reject) => {
          const started = performance.now();
          let previous = "",
            frames = 0;
          const frame = () => {
            const pane = document.getElementById(id),
              body = pane?.querySelector(".yomni-tool-execution-body");
            const paneRect = pane?.getBoundingClientRect(),
              bodyRect = body?.getBoundingClientRect();
            const current =
              paneRect && bodyRect
                ? [
                    paneRect.width,
                    paneRect.height,
                    bodyRect.width,
                    bodyRect.height,
                  ]
                    .map((value) => Math.round(value * 10))
                    .join(":")
                : "";
            frames =
              current &&
              current === previous &&
              paneRect.height > 0 &&
              bodyRect.height > 0
                ? frames + 1
                : 0;
            previous = current;
            if (frames >= 4)
              return done({
                stableFrames: frames,
                screenshotWaitMs: performance.now() - started,
                pane: { width: paneRect.width, height: paneRect.height },
                body: {
                  width: bodyRect.width,
                  height: bodyRect.height,
                  text: body.textContent.slice(0, 1000),
                  images: body.querySelectorAll("img").length,
                },
              });
            if (performance.now() - started > 5000)
              return reject(
                new Error(
                  "Result pane did not reach stable geometry for its screenshot",
                ),
              );
            requestAnimationFrame(frame);
          };
          requestAnimationFrame(frame);
        }),
      controls,
    );
    await summary.scrollIntoViewIfNeeded();
    return {
      name,
      status: "passed",
      customRendererVerified: false,
      validation:
        "Generic/fallback body smoke only: authoritative persisted call, matching input/result, stable visible body. Custom module rendering requires screenshot review.",
      alreadyExpanded,
      automationWallMs: performance.now() - started,
      ...measurement,
      ...stable,
    };
  } finally {
    await page
      .evaluate(() => {
        globalThis.__allToolsCard?.close();
        delete globalThis.__allToolsCard;
      })
      .catch(() => {});
  }
}

async function resultCard(saved, message, usedPanes) {
  const summaries = page.locator(".yomni-tool-execution-summary");
  const targets = Object.values(saved.input || {})
    .filter(
      (value) =>
        typeof value === "string" && value.length > 1 && value.length < 200,
    )
    .flatMap((value) => {
      const normalized = value.replaceAll("\\", "/");
      return [
        value,
        normalized.split("/").at(-1),
        normalized.replace(/^https?:\/\//, ""),
      ];
    });
  const candidates = await summaries.evaluateAll((elements) =>
    elements.map((element, index) => ({
      index,
      pane: element.getAttribute("aria-controls"),
      title: element.textContent || "",
    })),
  );
  candidates.sort(
    (left, right) =>
      Number(targets.some((target) => right.title.includes(target))) -
      Number(targets.some((target) => left.title.includes(target))),
  );
  for (const candidate of candidates) {
    if (!candidate.pane || usedPanes.has(candidate.pane)) continue;
    const summary = page.locator(
      `.yomni-tool-execution-summary[aria-controls=${JSON.stringify(candidate.pane)}]`,
    );
    if (!(await summary.isVisible())) continue;
    const measurement = await openCard(summary, saved.name);
    const details = summary
      .locator("xpath=ancestor::section[1]")
      .locator(".yomni-tool-execution-raw");
    const wasOpen = await details.evaluate((node) => node.open);
    if (!wasOpen) await details.locator("summary").press("Enter");
    const rawValues = details.locator("pre");
    await expect(rawValues.first()).toBeVisible();
    const raw = await rawValues.allTextContents();
    if (!wasOpen) await details.locator("summary").press("Enter");
    if (
      raw.length < 2 ||
      !isDeepStrictEqual(parse(raw[0]), saved.input) ||
      !isDeepStrictEqual(parse(raw[1]), parse(message.content))
    )
      continue;
    usedPanes.add(candidate.pane);
    return {
      summary,
      measurement,
      association: {
        title: candidate.title,
        rawInputMatches: true,
        rawResultMatches: true,
        expectedTargets: targets,
      },
    };
  }
  throw Object.assign(
    new Error(
      `The test could not associate a displayed card with the persisted input and result for ${saved.name} (${saved.id}); a custom renderer may use a different projection`,
    ),
    { code: "RENDER_OBSERVATION_UNCONFIRMED" },
  );
}

async function validateCards(row, history) {
  const activity = page.locator(".yomni-agent-activity-toggle");
  for (const toggle of await activity.all())
    if (
      (await toggle.isVisible()) &&
      (await toggle.getAttribute("aria-expanded")) !== "true"
    )
      await toggle.click();
  for (const toggle of await page.locator(".yomni-agent-tool-group-toggle").all())
    if (
      (await toggle.isVisible()) &&
      (await toggle.getAttribute("aria-expanded")) !== "true"
    )
      await toggle.click();
  const calls = history.messages.flatMap((message) => message.toolCalls || []);
  const businessCalls = row.calls.filter(
    (item) =>
      !item.discovery &&
      !item.infrastructure &&
      item.status !== "expected-error",
  );
  row.expectedRejections = row.calls
    .filter((item) => item.status === "expected-error")
    .map((item) => ({
      tool: item.tool,
      callId: item.callId,
      value: item.value,
      rendering: "not-tested",
      reason:
        "Expected precondition rejection; excluded from successful result-card smoke",
    }));
  row.rendering = [];
  const usedPanes = new Set();
  for (const observed of businessCalls) {
    const saved = calls.find((item) => item.id === observed.callId);
    const card = {
      tool: observed.tool,
      callId: observed.callId,
      status: "failed",
    };
    row.rendering.push(card);
    try {
      assert(
        saved,
        "The executed call must be retained in conversation history",
      );
      const message = history.messages.find(
        (item) => item.role === "tool" && item.toolCallId === saved.id,
      );
      assert(message, "The call must have a persisted result");
      const view = await call("toolsCatalog", "view", {
        sessionId: row.sessionId,
        callId: saved.id,
        phase: "result",
        locale: "en",
      });
      assert(
        view.request && typeof view.request === "object",
        "The public tool view must contain an authoritative presentation request",
      );
      assert.equal(typeof view.readOnly, "boolean");
      assert.equal(view.request.toolCallId, saved.id);
      assert.equal(view.request.tool?.name, saved.name);
      assert.equal(view.request.tool?.result, message.content);
      card.provider = view.provider || null;
      card.contract = {
        phase: view.request?.phase,
        readOnly: view.readOnly,
        admitted: Boolean(view.request),
        invokeError: view.invokeError,
      };
      const { measurement, association } = await resultCard(
        saved,
        message,
        usedPanes,
      );
      card.association = association;
      Object.assign(card, measurement);
      await page.screenshot({
        path: join(artifacts, `${row.id}-${observed.callId}.png`),
        animations: "disabled",
      });
      result.screenshots.push(
        join(artifacts, `${row.id}-${observed.callId}.png`),
      );
    } catch (error) {
      if (error?.code === "RENDER_OBSERVATION_UNCONFIRMED") {
        card.status = "unconfirmed";
        card.reason = error.message;
        card.customRendererVerified = false;
        card.screenshotType =
          "conversation-overview-not-associated-with-this-call";
        card.screenshot = join(artifacts, `${row.id}-renderer-overview.png`);
        await page
          .screenshot({ path: card.screenshot, animations: "disabled" })
          .catch(() => {});
      } else card.failure = errorText(error);
    }
  }
}

try {
  const bootstrap = join(artifacts, "bootstrap.mjs");
  const observerFile = join(artifacts, "terminal-ipc.jsonl");
  const observer =
    (process.env.YOMNI_ALL_TOOLS_TERMINAL_DIAGNOSTICS ??
      process.env.YOMNI_ALL_TOOLS_TERMINAL_DIAGNOSTICS) !== "0"
      ? `const {installTerminalIpcObserver}=await import(${JSON.stringify(new URL("./all-tools-terminal-observer.mjs", import.meta.url).href)});\nglobalThis.__allToolsTerminalObserver=await installTerminalIpcObserver({ipcMain,outputPath:${JSON.stringify(observerFile)}});\n`
      : "";
  result.terminalObserver = observer ? observerFile : null;
  await writeFile(
    bootstrap,
    `import {app,ipcMain} from 'electron';\napp.setPath('userData',${JSON.stringify(profile)});\n${observer}await import(${JSON.stringify(pathToFileURL(join(hostOut, "main/index.js")).href)});\n`,
  );
  result.mainSha256 = createHash("sha256")
    .update(await readFile(join(hostOut, "main/index.js")))
    .digest("hex");
  result.pluginLockSha256 = createHash("sha256")
    .update(await readFile(join(desktop, "plugin-packages/lock.json")))
    .digest("hex");
  server = createServer((request, response) => {
    void modelRequest(request, response).catch((error) => {
      if (active) active.row.failure = errorText(error);
      if (!response.headersSent)
        send(response, { content: `ALL_TOOLS_FIXTURE_ERROR:${error.message}` });
      else response.end();
    });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const env = {
    ...process.env,
    YOMNI_TEST_DATA: profile,
    YOMNI_DATA_DIR: profile,
    YOMNI_DEFAULT_CONFIG: join(desktop, "config/default.yml"),
    YOMNI_PLUGINS_DIR: plugins,
    YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
    ELECTRON_RENDERER_URL: "",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.YOMNI_DEV_BRIDGE_DIR;
  delete env.YOMNI_CONFIG;
  app = await electron.launch({
    args: [bootstrap],
    env,
    cwd: desktop,
    timeout: 60000,
    ...((process.env.YOMNI_E2E_ELECTRON ?? process.env.YOMNI_E2E_ELECTRON)
      ? {
          executablePath: resolve(
            process.env.YOMNI_E2E_ELECTRON ?? process.env.YOMNI_E2E_ELECTRON,
          ),
        }
      : {}),
  });
  child = app.process();
  result.pid = child.pid;
  result.ownedProcesses = [{ pid: child.pid, type: "main" }];
  child.once("exit", (code, signal) => {
    result.processExit = { code, signal, at: Date.now() };
  });
  result.runtime = await app.evaluate(() => ({
    executable: process.execPath,
    ...process.versions,
  }));
  for (const stream of [child.stdout, child.stderr])
    stream?.on("data", (chunk) => logs.push(String(chunk)));
  app.on("window", (target) =>
    target.on("pageerror", (error) => result.pageErrors.push(errorText(error))),
  );
  page = await workbenchPage(app);
  page.on("pageerror", (error) => result.pageErrors.push(errorText(error)));
  page.on("console", (message) => {
    if (message.type() === "error") {
      result.consoleErrors.push(message.text());
      result.consoleDetails.push({
        text: message.text(),
        location: message.location(),
      });
    }
  });
  page.setDefaultTimeout(10000);
  await prepareAccount(page, {
    username: "all-tools",
    password: "isolated-all-tools-password",
    displayName: "All tools acceptance",
  });
  await page
    .locator(".composer textarea")
    .waitFor({ state: "visible", timeout: 45000 });
  await page.setViewportSize({ width: 1280, height: 900 });
  await nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    "projectOperations",
    "importDirectory",
    { path: workspace, displayName: "All tools isolated acceptance" },
  );
  const projects = (
    await nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      "projects",
      "snapshot",
    )
  ).snapshot;
  const project = projects.items.find((item) => item.id === projects.activeId);
  assert(
    project && resolve(project.path) === workspace,
    "The selected project must be the owned artifact workspace",
  );
  result.projectId = project.id;
  // Keep the real workspace root identity global; the ordinary service request.scope
  // carries operation scope without aborting the UI's mount for the same slot.
  await openTransport();
  serviceScope = { projectId: project.id };
  const model = await call("modelOperations", "save", {
    name: "All tools deterministic local fixture",
    protocol: "openai-chat",
    baseUrl: `${baseUrl}/v1`,
    apiKey: "local-fixture-only",
    defaultModel: "all-tools-fixture",
    models: ["all-tools-fixture"],
    enabled: true,
  });
  const selection = {
    profileId: model.id,
    model: "all-tools-fixture",
    reasoningEffort: "none",
  };
  await call("modelOperations", "setDefault", { selection });
  result.approvalsBefore = await call("toolsCatalog", "approvals");
  await call("toolsManagement", "setApprovalMode", { mode: "full" });
  let gitReady = false;
  try {
    await writeFile(
      join(workspace, "all-tools-git-seed.txt"),
      "ALL_TOOLS_GIT_SEED\n",
    );
    await runFile("git", ["init", "--initial-branch=main", workspace], {
      windowsHide: true,
    });
    await runFile("git", ["-C", workspace, "add", "all-tools-git-seed.txt"], {
      windowsHide: true,
    });
    await runFile(
      "git",
      [
        "-C",
        workspace,
        "-c",
        "user.name=All tools fixture",
        "-c",
        "user.email=fixture@localhost",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-m",
        "test fixture seed",
      ],
      { windowsHide: true },
    );
    gitReady = true;
  } catch (error) {
    result.gitFixtureError = errorText(error);
  }
  context = {
    workspace,
    baseUrl,
    platform: process.platform,
    page,
    app,
    call,
    projectId: project.id,
    artifacts,
    browserFirst:
      focusedBrowser ||
      requestedCases?.includes("browser-create-first") === true,
    state: {},
    readFile,
    writeFile,
    gitReady,
    async attachFixture(path) {
      const file = resolve(path);
      assert(
        file.startsWith(workspace + sep),
        "Only the owned workspace fixture can be uploaded",
      );
      const attachment = await page.evaluate(
        ({ name, bytes, scope }) =>
          globalThis.__allTools.call({
            operation: "call",
            alias: "attachmentUploads",
            method: "upload",
            input: {
              name,
              bytes: new Uint8Array(bytes),
              mimeType: "text/plain",
            },
            scope,
          }),
        {
          name: basename(file),
          bytes: [...(await readFile(file))],
          scope: serviceScope,
        },
      );
      assert.equal(typeof attachment.id, "string");
      active.state.attachmentIds ??= [];
      active.state.attachmentIds.push(attachment.id);
      return attachment.id;
    },
    async openAssistantFixture(input) {
      const opened = await page.evaluate(
        async ({ input, projectId }) => {
          const slot = "yomni.app-shell.workspace-modes";
          const root = (request) =>
            globalThis.yomniPlatform.ui.slotCall({
              slot,
              locale: "en",
              request,
            });
          const mounted = await root({
            operation: "mount",
            slot,
            context: { locale: "en" },
          });
          try {
            const item = mounted.snapshot.contributions.find(
              (item) => item.id === "yomni.app-assistants.workspace-mode",
            );
            if (!item)
              throw new Error(
                "The declared assistant workspace contribution is unavailable",
              );
            const invoke = (input) =>
              root({
                operation: "invoke",
                mount: mounted.id,
                handle: item.handle,
                command: "yomni.app-assistants.ui",
                input,
              });
            const assistant = await invoke({ operation: "create", input });
            const conversation = await invoke({
              operation: "open",
              input: { id: assistant.id, fresh: true, projectId },
            });
            return {
              assistantId: assistant.id,
              sessionId: conversation.id,
              projectId: conversation.projectId,
            };
          } finally {
            await root({ operation: "dispose", mount: mounted.id });
          }
        },
        { input, projectId: project.id },
      );
      assert.equal(opened.projectId, project.id);
      const picker = page.getByRole("combobox", {
        name: /^(工作模式|Workspace mode)$/,
      });
      await picker.click();
      await page.getByRole("option", { name: /^(伙伴|Companions)$/ }).click();
      const item = page
        .locator(".yomni-assistant-list-item")
        .filter({ hasText: input.name })
        .first();
      await item.waitFor({ state: "visible", timeout: 15000 });
      await item.click();
      await page
        .locator(".assistant-plugin-content")
        .waitFor({ state: "visible", timeout: 15000 });
      await expect(item).toHaveAttribute("aria-current", "page");
      return opened;
    },
    async checkWorktreeCleanup(path) {
      const target = resolve(path);
      if (!target.startsWith(resolve(artifacts) + sep))
        throw new Error(
          "Worktree cleanup target is outside this owned test artifact directory",
        );
      const { stdout, stderr } = await runFile(
        process.execPath,
        [
          join(desktop, "../../tools/check-worktree-cleanup.mjs"),
          "--path",
          target,
        ],
        { cwd: resolve(desktop, "../.."), windowsHide: true },
      );
      result.worktreeCleanupChecks ??= [];
      result.worktreeCleanupChecks.push({
        path: target,
        exitCode: 0,
        stdout,
        stderr,
      });
    },
  };
  const prepared = await createCases(context);
  cases = Array.isArray(prepared) ? prepared : prepared.cases;
  if (!Array.isArray(cases))
    throw new Error("createCases must return cases or {cases, serve?, close?}");
  context.serve = prepared.serve;
  context.close = prepared.close;
  if (focusedBrowser) {
    result.browserAccess = {
      dependency: "yomni.desktop-data-client",
      snapshots: [],
    };
    for (const enabled of [false, true]) {
      const input = { id: "yomni.desktop-data-client", enabled };
      const approval = enabled
        ? await call("pluginManagement", "prepareEnable", input)
        : undefined;
      await call("pluginManagement", "setEnabled", {
        ...input,
        ...(approval ? { token: approval.token } : {}),
      });
      const inventory = await call("pluginCatalog", "list");
      const tools = await call("toolsCatalog", "settings", {
        scope: { projectId: project.id },
      });
      const plugins = inventory.plugins
        .filter((item) =>
          [
            "yomni.browser",
            "yomni.native-browser",
            "yomni.desktop-data-client",
          ].includes(item.manifest.id),
        )
        .map((item) => ({
          id: item.manifest.id,
          enabled: item.enabled,
          effectiveEnabled: item.effectiveEnabled,
          state: item.state,
          error: item.error,
          issues: item.issues,
        }));
      const toolPreferences = tools.tools
        .filter((item) => item.owner === "yomni.browser")
        .map((item) => ({ id: item.definition.id, enabled: item.enabled }));
      const diagnostics = plugins
        .filter((item) => item.id !== "yomni.desktop-data-client")
        .flatMap((item) =>
          [
            item.error,
            ...(item.issues || []).map((issue) =>
              typeof issue === "string" ? issue : issue.message || issue.code,
            ),
          ].filter(Boolean),
        );
      result.browserAccess.snapshots.push({
        dependencyEnabled: enabled,
        plugins,
        toolPreferences,
        diagnostics,
        catalogIssues: tools.issues,
      });
      const browserProviders = plugins.filter(
        (item) => item.id !== "yomni.desktop-data-client",
      );
      assert.equal(
        browserProviders.length,
        2,
        "The frozen host must expose the browser and its declared native provider",
      );
      assert(
        browserProviders.every((item) => item.effectiveEnabled === enabled),
        "Public plugin effective availability must follow the declared data dependency",
      );
      if (!enabled) {
        assert(
          diagnostics.length,
          "Unavailable browser must expose a public dependency diagnostic",
        );
      }
    }
  }
  const inventory = await call("pluginCatalog", "list");
  result.pluginsInventory = inventory;
  const catalog = await call("toolsCatalog", "settings", {
    scope: { projectId: project.id },
  });
  result.catalogBefore = catalog;
  const manifestTools = inventory.plugins.flatMap((plugin) =>
    (plugin.manifest.tools || []).map((definition) => ({
      tool: definition.id,
      owner: plugin.manifest.id,
      definition,
      providerEnabled: plugin.enabled,
      providerState: plugin.state,
    })),
  );
  const denominator = new Map(manifestTools.map((item) => [item.tool, item]));
  for (const entry of catalog.tools)
    denominator.set(entry.definition.id, {
      ...(denominator.get(entry.definition.id) || {}),
      tool: entry.definition.id,
      owner: entry.owner,
      definition: entry.definition,
      runtime: entry,
    });
  result.undiscoveredCandidates = cases.flatMap((spec) =>
    (spec.tools || spec.steps?.map((step) => step.tool) || [])
      .filter((tool) => !denominator.has(tool))
      .map((tool) => ({
        tool,
        case: spec.id,
        reason:
          spec.blockedReason ||
          "Candidate absent from manifest and actual runtime catalog; excluded from discovered-tool denominator",
      })),
  );
  result.manifestToolCount = manifestTools.length;
  result.manifestProviderCount = new Set(
    manifestTools.map((item) => item.owner),
  ).size;
  result.toolProviders = inventory.plugins.flatMap((plugin) =>
    Object.entries(plugin.manifest.provides || {})
      .filter(([, offer]) => offer.contract === "yomni.tools.provider")
      .map(([service]) => ({
        owner: plugin.manifest.id,
        service,
        dynamic: !(plugin.manifest.tools || []).length,
        enabled: plugin.enabled,
        state: plugin.state,
      })),
  );
  const selectedCases = focusedBrowser
    ? ["browser-create-first"]
    : requestedCases;
  result.filter = selectedCases || null;
  result.scopeLimited = Boolean(selectedCases?.length);
  if (
    selectedCases?.length &&
    !cases.some(
      (spec) =>
        selectedCases.includes(spec.id) ||
        spec.tools?.some((tool) => selectedCases.includes(tool)),
    )
  )
    throw new Error("The requested case/tool filter matches no fixture");
  for (const spec of cases) {
    const row = {
      id: spec.id,
      tools: spec.tools || spec.steps?.map((step) => step.tool) || [],
      calls: [],
      issued: [],
      requests: [],
      status: "blocked",
    };
    result.cases.push(row);
    if (
      selectedCases &&
      !selectedCases.includes(spec.id) &&
      !row.tools.some((tool) => selectedCases.includes(tool))
    ) {
      row.reason = "Not selected in this targeted test run";
      continue;
    }
    if (spec.blockedReason) {
      row.reason = spec.blockedReason;
      continue;
    }
    const missing = row.tools.filter(
      (id) =>
        !catalog.tools.some(
          (entry) => entry.definition.id === id && entry.enabled,
        ),
    );
    if (missing.length) {
      row.unavailable = missing.map((tool) => {
        const manifest = denominator.get(tool);
        const runtime = catalog.tools.find(
          (entry) => entry.definition.id === tool,
        );
        const issue = catalog.issues?.find(
          (entry) => entry.owner === manifest?.owner,
        );
        return {
          tool,
          owner: manifest?.owner,
          category:
            runtime && !runtime.enabled
              ? "tool-disabled"
              : manifest?.providerEnabled === false
                ? "provider-disabled"
                : issue
                  ? "provider-configuration-or-discovery"
                  : manifest
                    ? "not-registered-or-admitted"
                    : "not-installed",
          detail: issue?.message,
        };
      });
      row.reason = `Tools unavailable in the real catalog: ${row.unavailable.map((entry) => `${entry.tool} (${entry.category})`).join(", ")}`;
      continue;
    }
    if (!spec.steps?.length) {
      row.reason = "No valid executable fixture steps";
      continue;
    }
    const state = { results: [] };
    let release;
    const ready = new Promise((resolve) => {
      release = resolve;
    });
    active = {
      spec,
      row,
      state,
      index: 0,
      discovered: new Set(),
      ready,
      release,
    };
    row.startedAt = Date.now();
    console.log(`[all-tools] starting ${spec.id}`);
    try {
      serviceScope = { projectId: project.id };
      let conversation, run;
      if (focusedBrowser) {
        row.entry = "ui-send";
        row.modelReadyGate = false;
        delete context.sessionId;
        const projectPicker = page
          .locator(".composer-project-picker:visible > button")
          .first();
        await projectPicker.click();
        await page
          .locator(".composer-project-options:visible")
          .getByRole("menuitem", { name: project.name, exact: true })
          .click();
        await expect(projectPicker).toContainText(project.name);
        const selectedProject = (await call("projects", "snapshot")).snapshot;
        row.uiSelectedProjectId = selectedProject.activeId;
        assert.equal(
          selectedProject.activeId,
          project.id,
          "The normal UI project selection must activate the isolated fixture project",
        );
        await page
          .getByRole("button", { name: /^(新对话|New conversation)$/ })
          .first()
          .click();
        await expect(projectPicker).toContainText(project.name);
        const editor = page.locator(".composer textarea");
        await expect(editor).toBeEditable();
        await editor.fill(
          `YOMNI_ALL_TOOLS_CASE:${spec.id}\nCreate a browser tab for the local fixture and take a screenshot.`,
        );
        const send = page.getByRole("button", { name: /^(发送|Send)$/ });
        await send.evaluate((button) =>
          button.addEventListener(
            "click",
            () => {
              globalThis.__allToolsUiSendAt = Date.now();
            },
            { once: true, capture: true },
          ),
        );
        const since = Date.now();
        await send.click();
        await page.waitForFunction(
          (since) =>
            globalThis.__allTools.events.some(
              ({ at, event }) => at >= since && event.type === "run.started",
            ),
          since,
          { timeout, polling: 20 },
        );
        const started = await page.evaluate(
          (since) => ({
            ...globalThis.__allTools.events.find(
              ({ at, event }) => at >= since && event.type === "run.started",
            ),
            uiSendAt: globalThis.__allToolsUiSendAt,
          }),
          since,
        );
        row.uiSendAt = started.uiSendAt;
        conversation = { id: started.event.sessionId };
        row.runStartedProjectId = started.event.projectId ?? null;
        run = { runId: started.event.runId };
        row.sessionId = conversation.id;
        row.runId = run.runId;
        context.sessionId = conversation.id;
        serviceScope = { sessionId: conversation.id };
      } else {
        row.entry = "public-run-api";
        conversation = await call("workflowWrite", "create", {
          args: [project.id],
        });
        row.sessionId = conversation.id;
        context.sessionId = conversation.id;
        serviceScope = { projectId: project.id, sessionId: conversation.id };
        await spec.prepare?.({ ...context, state });
        if (state.sessionId && state.sessionId !== conversation.id) {
          serviceScope = { projectId: project.id, sessionId: state.sessionId };
          conversation = await call("workflowQuery", "get", {
            args: [state.sessionId],
          });
          assert.equal(conversation.projectId, project.id);
          row.sessionId = conversation.id;
          context.sessionId = conversation.id;
          serviceScope = { projectId: project.id, sessionId: conversation.id };
        }
        run = await call("runsCommands", "start", {
          args: [
            {
              projectId: project.id,
              sessionId: conversation.id,
              content: `YOMNI_ALL_TOOLS_CASE:${spec.id}\nExecute the deterministic local acceptance steps.`,
              selection,
              ...(state.executor ? { executor: state.executor } : {}),
              ...(state.attachmentIds
                ? { attachmentIds: state.attachmentIds }
                : {}),
            },
          ],
        });
        row.runId = run.runId;
        // Empty drafts are intentionally absent from the sidebar. The ordinary
        // start writes the user message first; only then navigate to its real row.
        if (!state.sessionId)
          await page
            .locator(
              `[data-sidebar-session=${JSON.stringify(conversation.id)}]`,
            )
            .first()
            .click();
        await expect(
          page
            .locator('[data-message-role="user"]')
            .filter({ hasText: `YOMNI_ALL_TOOLS_CASE:${spec.id}` }),
        ).toBeVisible();
        await expect(page.locator(".composer textarea")).toBeEditable();
        await page.evaluate(
          () =>
            new Promise((done) =>
              requestAnimationFrame(() => requestAnimationFrame(done)),
            ),
        );
        row.conversationReadyAt = Date.now();
        release();
      }
      const interaction = Promise.resolve()
        .then(() => spec.interact?.({ ...context, state }))
        .catch((error) => {
          row.interactionFailure = errorText(error);
        });
      await page.waitForFunction(
        ({ runId }) =>
          globalThis.__allTools.events.some(
            ({ event }) =>
              event.runId === runId &&
              ["run.completed", "run.failed", "run.cancelled"].includes(
                event.type,
              ),
          ),
        { runId: run.runId },
        { timeout, polling: 20 },
      );
      await interaction;
      assert(!row.interactionFailure, row.interactionFailure);
      row.events = await page.evaluate(
        (runId) =>
          globalThis.__allTools.events.filter(
            ({ event }) => event.runId === runId,
          ),
        run.runId,
      );
      if (focusedBrowser) {
        const first = row.events.find(
          ({ event }) =>
            event.type === "tool.started" && event.name.startsWith("browser_"),
        );
        result.browserAccess.firstBrowserTool = first?.event.name;
        assert.equal(
          first?.event.name,
          "browser_create",
          "The fresh UI run must create its first browser tab without an earlier browser operation",
        );
      }
      row.terminal = row.events.find(({ event }) =>
        ["run.completed", "run.failed", "run.cancelled"].includes(event.type),
      )?.event;
      assert.equal(
        row.terminal?.type,
        "run.completed",
        JSON.stringify(row.terminal),
      );
      if (row.blockedReason) {
        row.reason = row.blockedReason;
        continue;
      }
      assert.equal(
        active.index,
        spec.steps.length,
        "Every prescribed valid tool call must finish",
      );
      assert(!row.failure, row.failure);
      const history = await call("workflowQuery", "get", {
        args: [conversation.id],
      });
      if (focusedBrowser) {
        row.recordedProjectId = history.projectId;
        assert.equal(
          history.projectId,
          project.id,
          "The actual conversation record must belong to the isolated project selected in the UI",
        );
        serviceScope = { projectId: history.projectId, sessionId: history.id };
      }
      await writeFile(
        join(artifacts, `${spec.id}-conversation.json`),
        JSON.stringify(history, null, 2),
      );
      for (const observed of row.calls) {
        const begin = row.events.find(
          ({ event }) =>
            event.type === "tool.started" && event.call.id === observed.callId,
        );
        const end = row.events.find(
          ({ event }) =>
            event.type === "tool.finished" &&
            event.message.toolCallId === observed.callId,
        );
        observed.publicExecutionMs = begin && end ? end.at - begin.at : null;
        observed.modelRoundTripMs = observed.receivedAt - observed.sentAt;
      }
      row.status = "passed";
      await validateCards(row, history);
      if (row.rendering.some((card) => card.status === "failed"))
        row.renderingStatus = "failed";
      else if (row.rendering.some((card) => card.status === "unconfirmed"))
        row.renderingStatus = "unconfirmed";
      else row.renderingStatus = row.rendering.length ? "passed" : "not-tested";
    } catch (error) {
      if (error?.name === "CaseBlockedError") {
        row.status = "blocked";
        row.reason = error.message;
      } else {
        row.status = "failed";
        row.failure = errorText(error);
      }
      release();
      if (row.runId)
        row.events = await page
          .evaluate(
            (runId) =>
              globalThis.__allTools.events.filter(
                ({ event }) => event.runId === runId,
              ),
            row.runId,
          )
          .catch(() => []);
      if (
        active.pending &&
        !active.pending.discovery &&
        !row.calls.some((observed) => observed.callId === active.pending.callId)
      ) {
        const pending = active.pending;
        row.calls.push({
          tool: pending.step.tool,
          input: pending.input,
          callId: pending.callId,
          wireName: pending.wireName,
          sentAt: pending.sentAt,
          ...(pending.observed || {}),
          discovery: false,
          status: "failed",
          failure: errorText(error),
          resultReceived: Boolean(pending.observed),
        });
      }
      if (row.runId)
        await call("runsControl", "cancel", { args: [row.runId] }).catch(
          (failure) => {
            row.cancelFailure = errorText(failure);
          },
        );
      await page
        .screenshot({ path: join(artifacts, `${spec.id}-failure.png`) })
        .catch(() => {});
    } finally {
      row.finishedAt = Date.now();
      row.elapsedMs = row.finishedAt - row.startedAt;
      await Promise.resolve()
        .then(() => spec.cleanup?.({ ...context, state }))
        .catch((error) => {
          row.cleanupFailure = errorText(error);
        });
      active = undefined;
      console.log(
        `[all-tools] ${spec.id}: ${row.status} (${row.elapsedMs}ms), rendering=${row.renderingStatus || "not-tested"}`,
      );
      await save();
    }
  }
  result.catalogAfter = await call("toolsCatalog", "settings", {
    scope: { projectId: project.id },
  });
  for (const entry of result.catalogAfter.tools)
    if (!denominator.has(entry.definition.id))
      denominator.set(entry.definition.id, {
        tool: entry.definition.id,
        owner: entry.owner,
        definition: entry.definition,
        runtime: entry,
        dynamicDiscoveredAfterRun: true,
      });
  for (const [id, item] of denominator) {
    const rows = result.cases.filter((row) => row.tools.includes(id));
    const executions = rows.flatMap((row) =>
      row.calls.filter(
        (observed) =>
          observed.tool === id &&
          !observed.discovery &&
          !observed.infrastructure,
      ),
    );
    const rendering = rows.flatMap(
      (row) => row.rendering?.filter((card) => card.tool === id) || [],
    );
    const valid = executions.filter((observed) => observed.status === "passed");
    const failed = executions.some((observed) => observed.status === "failed");
    const rejected = executions.filter(
      (observed) => observed.status === "expected-error",
    );
    const issued = rows.flatMap((row) =>
      row.issued.filter(
        (observed) => observed.tool === id && !observed.discovery,
      ),
    );
    result.coverage.push({
      tool: id,
      owner: item.owner,
      manifest: manifestTools.some((tool) => tool.tool === id),
      runtimeVisible: Boolean(item.runtime),
      providerEnabled: item.providerEnabled,
      providerState: item.providerState,
      status: !rows.length
        ? "coverage-gap"
        : failed
          ? "failed"
          : valid.length
            ? "passed"
            : rejected.length
              ? "expected-rejection"
              : "blocked",
      reason: rows.length
        ? rows
            .map((row) => row.reason || row.failure)
            .filter(Boolean)
            .join("; ") ||
          (!issued.length
            ? "Not executed; a prerequisite step or fixture condition prevented this call"
            : undefined)
        : "No valid business fixture is registered for this tool",
      issuedCount: issued.length,
      executionCount: executions.length,
      validExecutionCount: valid.length,
      expectedErrorCount: rejected.length,
      publicExecutionMs: executions.map(
        (observed) => observed.publicExecutionMs,
      ),
      rendering: rendering.some((card) => card.status === "failed")
        ? "failed"
        : rendering.some((card) => card.status === "unconfirmed")
          ? "unconfirmed"
          : rendering.length
            ? "passed"
            : "not-tested",
    });
  }
  result.passed =
    !result.pageErrors.length &&
    !result.consoleErrors.length &&
    result.cases.every(
      (row) => row.status !== "failed" && row.renderingStatus !== "failed",
    ) &&
    result.coverage.every((row) => row.status !== "coverage-gap");
  result.infrastructure = [
    "yomni_tool_search",
    "yomni_tool_call",
    "tool_result_read",
  ].map((tool) => {
    const calls = result.cases
      .flatMap((row) => row.calls)
      .filter((observed) => observed.wireName === tool);
    return {
      tool,
      calls: calls.length,
      passedAssertions: calls.filter((observed) => observed.status === "passed")
        .length,
      failedAssertions: calls.filter((observed) => observed.status === "failed")
        .length,
      results: calls
        .filter((observed) => observed.infrastructure)
        .map(({ value, status, failure }) => ({ value, status, failure })),
    };
  });
  result.allToolsPassed =
    result.passed &&
    !result.scopeLimited &&
    result.coverage.every(
      (row) => row.status === "passed" && row.rendering === "passed",
    );
} catch (error) {
  result.failure = errorText(error);
} finally {
  await Promise.resolve()
    .then(() => context?.close?.())
    .catch((error) => {
      result.fixtureCleanupFailure = errorText(error);
    });
  if (page && !page.isClosed())
    await page
      .evaluate(async () => {
        const state = globalThis.__allTools;
        if (!state) return;
        try {
          await state.call({ operation: "close", id: state.channel });
        } finally {
          await state.root({ operation: "dispose", mount: state.mount });
          delete globalThis.__allTools;
        }
      })
      .catch((error) => {
        result.transportCleanupFailure = errorText(error);
      });
  if (app && child?.exitCode === null && page && !page.isClosed()) {
    await app
      .evaluate(async () => {
        await globalThis.__allToolsTerminalObserver?.flush();
      })
      .catch((error) => {
        result.terminalObserverFailure = errorText(error);
      });
    const started = Date.now();
    const closed = app.waitForEvent("close", { timeout: 20000 });
    void nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      "application",
      "quit",
    ).catch(() => {});
    try {
      await closed;
      result.shutdown = { graceful: true, elapsedMs: Date.now() - started };
    } catch (error) {
      result.shutdown = { graceful: false, error: errorText(error) };
      await app.close();
    }
  } else if (child?.exitCode === null) await app.close();
  if (server) {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
  result.exitCode = child?.exitCode;
  result.ownedProcesses = result.ownedProcesses?.map((entry) => {
    let alive = false;
    try {
      process.kill(entry.pid, 0);
      alive = true;
    } catch (error) {
      alive = error.code !== "ESRCH";
    }
    return { ...entry, aliveAtCleanup: alive };
  });
  result.handlerErrors = logs
    .join("")
    .split(/\r?\n/)
    .filter((line) =>
      /Error occurred in handler|UnhandledPromiseRejection|uncaughtException/.test(
        line,
      ),
    );
  result.passed &&=
    result.exitCode === 0 &&
    result.shutdown?.graceful === true &&
    !result.handlerErrors.length &&
    !result.fixtureCleanupFailure &&
    !result.transportCleanupFailure &&
    result.cases.every((row) => !row.cleanupFailure);
  result.allToolsPassed &&= result.passed;
  await writeFile(join(artifacts, "host.log"), logs.join(""));
  await save();
  await writeFile(join(artifacts, "summary.md"), artifactSummary(result));
  console.log(
    JSON.stringify({
      artifacts,
      passed: result.passed,
      scopeLimited: result.scopeLimited,
      filter: result.filter,
      allToolsPassed: result.allToolsPassed,
      cases: result.cases.map(({ id, status, renderingStatus, reason }) => ({
        id,
        status,
        renderingStatus,
        reason,
      })),
      coverage: result.coverage.reduce(
        (all, row) => ({ ...all, [row.status]: (all[row.status] || 0) + 1 }),
        {},
      ),
      pageErrors: result.pageErrors.length,
      handlerErrors: result.handlerErrors.length,
      shutdown: result.shutdown,
    }),
  );
  if (!result.passed) process.exitCode = 1;
}
