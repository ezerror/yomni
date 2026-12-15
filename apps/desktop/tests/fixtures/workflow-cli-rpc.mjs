import { appendFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";

// Isolated desktop acceptance server: no model calls, account access or tools.
const log =
  process.env.YOMNI_TEST_CLI_REQUESTS;
if (!log) throw new Error("Missing isolated CLI request log");
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const options = {
  "workflow-cli-a": ["low", "high", "xhigh", "default", "max", "native:auto"],
  "workflow-cli-b": ["high", "xhigh"],
};
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.id === undefined) return;
  let result = {};
  if (request.method === "account/read")
    result = { account: null, requiresOpenaiAuth: false };
  if (request.method === "model/list")
    result = {
      data: Object.entries(options).map(([model, efforts]) => ({
        model,
        displayName: model,
        defaultReasoningEffort: model === "workflow-cli-a" ? "high" : undefined,
        supportedReasoningEfforts: efforts.map((reasoningEffort) => ({
          reasoningEffort,
        })),
      })),
      nextCursor: null,
    };
  if (request.method === "thread/start" || request.method === "thread/resume")
    result = { thread: { id: request.params.threadId || randomUUID() } };
  if (request.method === "turn/start") {
    appendFileSync(log, JSON.stringify(request.params) + "\n");
    const turnId = randomUUID();
    result = { turn: { id: turnId } };
    send({ id: request.id, result });
    setTimeout(() => {
      const params = { threadId: request.params.threadId, turnId };
      send({
        method: "item/agentMessage/delta",
        params: {
          ...params,
          delta: "<handoff>CLI workflow complete.</handoff>",
        },
      });
      send({
        method: "turn/completed",
        params: { ...params, turn: { id: turnId, status: "completed" } },
      });
    }, 5);
    return;
  }
  send({ id: request.id, result });
});
