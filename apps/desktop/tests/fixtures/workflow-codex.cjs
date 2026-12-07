const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const log = path.join(__dirname, "wire.jsonl");
fs.appendFileSync(
  log,
  JSON.stringify({ kind: "spawn", pid: process.pid }) + "\n",
);
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const value = JSON.parse(line);
  fs.appendFileSync(log, JSON.stringify(value) + "\n");
  if (value.id === undefined) return;
  let result = {};
  if (value.method === "account/read")
    result = { account: { type: "chatgpt" }, requiresOpenaiAuth: false };
  if (value.method === "windowsSandbox/readiness")
    result = { status: "ready" };
  if (value.method === "model/list")
    result = {
      data: [
        {
          model: "low-model",
          supportedReasoningEfforts: [{ reasoningEffort: "low" }],
        },
        {
          model: "high-model",
          supportedReasoningEfforts: [
            { reasoningEffort: "high" },
            { reasoningEffort: "xhigh" },
          ],
        },
        {
          model: "native-model",
          supportedReasoningEfforts: [
            { reasoningEffort: "default" },
            { reasoningEffort: "max" },
            { reasoningEffort: "ultra-native" },
          ],
        },
      ],
      nextCursor: null,
    };
  if (value.method === "thread/start" || value.method === "thread/resume")
    result = {
      thread: { id: value.params.threadId || "thread-" + process.pid },
    };
  if (value.method === "turn/start")
    result = { turn: { id: "turn-" + process.pid } };
  send({ id: value.id, result });
  if (value.method === "turn/start") {
    send({
      method: "item/agentMessage/delta",
      params: {
        threadId: value.params.threadId,
        delta: "<handoff>Fixture completed.</handoff>",
      },
    });
    send({
      method: "turn/completed",
      params: {
        threadId: value.params.threadId,
        turn: { id: "turn-" + process.pid, status: "completed" },
      },
    });
  }
});
