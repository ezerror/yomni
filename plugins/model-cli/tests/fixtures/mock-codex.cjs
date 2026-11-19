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
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const input = JSON.parse(line);
  record({ kind: "rpc", ...input });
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
  if (input.method === "account/read")
    result = {
      account: { email: "fixture@example.test", type: "chatgpt" },
      requiresOpenaiAuth: true,
    };
  if (input.method === "account/login/start")
    result = {
      authUrl: "https://auth.openai.com/fixture",
      loginId: "fixture-login",
    };
  if (input.method === "account/rateLimits/read")
    result = {
      rateLimits: {
        primary: {
          usedPercent: 58,
          windowDurationMins: 300,
          resetsAt: Math.floor(Date.now() / 1000) + 18000,
        },
        secondary: {
          usedPercent: 25,
          windowDurationMins: 10080,
          resetsAt: Math.floor(Date.now() / 1000) + 345600,
        },
        credits: { balance: "0.00", unlimited: false },
      },
      rateLimitResetCredits: { availableCount: 3 },
    };
  if (input.method === "model/list") {
    const catalog = path.join(__dirname, "models.json");
    result = {
      data: fs.existsSync(catalog)
        ? JSON.parse(fs.readFileSync(catalog, "utf8"))
        : [
            {
              model: "fixture",
              displayName: "Fixture",
              inputModalities: ["text", "image"],
              serviceTiers: [{ id: "priority", name: "Fast" }],
              supportedReasoningEfforts: [
                { reasoningEffort: "low" },
                { reasoningEffort: "high" },
              ],
            },
          ],
      nextCursor: null,
    };
  }
  if (input.method === "thread/start" || input.method === "thread/resume")
    result = { thread: { id: "fixture-thread", turns: [] } };
  if (input.method === "turn/start") result = { turn: { id: "fixture-turn" } };
  send({ id: input.id, result });
  if (input.method === "turn/start") {
    if (mode === "stall") return;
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
