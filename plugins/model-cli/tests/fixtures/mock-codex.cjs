const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const mode = path.basename(__filename).split(".")[0];
const log = path.join(__dirname, mode + ".jsonl");
const record = (value) => fs.appendFileSync(log, JSON.stringify(value) + "\n");
record({
  kind: "spawn",
  pid: process.pid,
  isolated: !!process.env.CODEX_HOME,
  apiKeyPresent: !!process.env.OPENAI_API_KEY,
});
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const notify = (method, params) =>
  send({
    method,
    params: { threadId: "fixture-thread", turnId: "fixture-turn", ...params },
  });
function complete() {
  notify("item/started", {
    item: {
      id: "native-tool",
      type: "commandExecution",
      command: "fixture command",
    },
  });
  notify("item/completed", {
    item: {
      id: "native-tool",
      type: "commandExecution",
      command: "fixture command",
      status: "completed",
      aggregatedOutput: "fixture evidence",
    },
  });
  notify("item/reasoning/summaryTextDelta", { delta: "native thought" });
  notify("item/agentMessage/delta", { delta: "native answer" });
  notify("thread/tokenUsage/updated", {
    tokenUsage: {
      last: {
        inputTokens: 5,
        outputTokens: 3,
        cachedInputTokens: 2,
        reasoningOutputTokens: 1,
      },
    },
  });
  notify("turn/completed", {
    turn: { id: "fixture-turn", status: "completed" },
  });
}
async function callHostTool() {
  const config = process.argv.find((argument) => argument.startsWith("mcp_servers.yomni="));
  const url = config?.match(/url="([^"]+)"/)?.[1];
  const token = process.env[config?.match(/bearer_token_env_var="([^"]+)"/)?.[1]];
  if (!url || !token) throw new Error("Missing host MCP configuration");
  notify("item/started", { item: { id: "host-tool", type: "mcpToolCall", server: "yomni", tool: "web_search" } });
  const response = await fetch(url, {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "web_search", arguments: { query: "fixture" } } }),
  });
  const reply = await response.json();
  if (reply.result?.content[0]?.text !== "fixture search result")
    throw new Error("Missing host MCP result");
  notify("item/completed", { item: { id: "host-tool", type: "mcpToolCall", server: "yomni", tool: "web_search", status: "completed" } });
  complete();
}
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const input = JSON.parse(line);
  record({ kind: "rpc", pid: process.pid, ...input });
  if (input.id === 700) {
    if (input.result?.decision === "accept") complete();
    else
      notify("turn/completed", {
        turn: {
          id: "fixture-turn",
          status: "failed",
          error: { message: "Action declined" },
        },
      });
    return;
  }
  if (!input.method || input.id === undefined) return;
  let result = {};
  if (input.method === "windowsSandbox/readiness") result = { status: "ready" };
  if (input.method === "account/read")
    result = {
      account: { email: "fixture@example.test", type: "chatgpt", planType: "pro_lite" },
      requiresOpenaiAuth: true,
    };
  if (input.method === "account/rateLimits/read") {
    const reset = Math.floor(Date.now() / 1000) + 3 * 86400 + 21 * 3600;
    result = {
      rateLimits: { limitId: "codex", secondary: { usedPercent: 39, windowDurationMins: 10080, resetsAt: reset }, primary: { usedPercent: 18, windowDurationMins: 300, resetsAt: reset }, credits: { balance: "0.00", hasCredits: false } },
      rateLimitsByLimitId: { premium: { limitName: "Premium models", secondary: { usedPercent: 65, windowDurationMins: 10080, resetsAt: reset } } },
    };
  }
  if (input.method === "account/login/start")
    result = {
      authUrl: "https://auth.openai.com/fixture",
      loginId: "fixture-login",
    };
  if (input.method === "model/list")
    result = {
      data: [
        {
          model: "fixture",
          displayName: "Fixture",
          inputModalities: ["text", "image"],
          serviceTiers: [{ id: "priority", name: "Fast" }],
          defaultReasoningEffort: "high",
          supportedReasoningEfforts: [
            { reasoningEffort: "low" },
            { reasoningEffort: "high" },
          ],
        },
      ],
      nextCursor: null,
    };
  if (input.method === "thread/start" || input.method === "thread/resume")
    result = { thread: { id: "fixture-thread", turns: [] } };
  if (input.method === "turn/start") result = { turn: { id: "fixture-turn" } };
  if (mode === "mcp-save") {
    if (["thread/start", "thread/resume", "thread/read", "thread/revert"].includes(input.method))
      result = { thread: { id: "fixture-thread", historyMode: "paginated", status: { type: "idle" } } };
    if (input.method === "thread/turns/list") {
      const reverted = fs.readFileSync(log, "utf8").trim().split("\n")
        .some(line => JSON.parse(line).method === "thread/revert");
      result = { data: reverted ? [] : [{ id: "fixture-turn", status: "completed" }], nextCursor: null };
    }
  }
  if (mode === "edit" && input.method === "thread/turns/list") {
    const interrupted = fs.readFileSync(log, "utf8").trim().split("\n")
      .map((line) => JSON.parse(line))
      .some(({ method, params }) => method === "turn/interrupt" && params.turnId === "fixture-turn");
    result = { data: [{ id: "fixture-turn", status: interrupted ? "interrupted" : "inProgress" }] };
  }
  send({ id: input.id, result });
  if (input.method === "turn/start") {
    if (mode === "edit" && input.params.input[0].text === "obsolete") {
      notify("item/agentMessage/delta", { delta: "partial" });
      return;
    }
    if (mode === "stall") return;
    if (mode === "mcp" || (mode === "mcp-save" && input.params.input[0].text.includes("original task"))) {
      void callHostTool().catch(() => process.exit(1));
      return;
    }
    if (mode === "approve") {
      send({
        id: 700,
        method: "item/commandExecution/requestApproval",
        params: {
          threadId: "fixture-thread",
          turnId: "fixture-turn",
          command: "fixture command",
        },
      });
      return;
    }
    if (mode === "image") {
      notify("item/completed", {
        item: {
          id: "native-image",
          type: "imageGeneration",
          status: "completed",
          result:
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==",
        },
      });
    }
    complete();
  }
});
