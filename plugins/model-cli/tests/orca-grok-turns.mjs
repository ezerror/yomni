import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

export async function compareGrokTurns(root, upstream, local) {
  const { GROK_ACP_DIALECT: orca } = await upstream.import(
    "/src/main/acp/acp-dialects/grok-dialect.ts",
  );
  const { contextTokensFromUsage } = await upstream.import(
    "/src/shared/agent-session/conversation-context/agent-session-context-usage.ts",
  );
  const { grokExtensions: target } = await local.import(
    "/src/protocols/grok-acp.ts",
  );
  const file = "grok-hook-denied.jsonl";
  const rows = (
    await readFile(join(root, "src/main/acp/fixtures", file), "utf8")
  )
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
  const request = rows[0].message;
  const {
    sessionId,
    _meta: { promptId },
  } = request.params;
  const scope = { session: { sessionId }, promptId, handshake: {} };
  const observe = target.turn(scope);
  const blocked = [];
  for (const { direction, message } of rows) {
    if (direction !== "in") continue;
    if (message.method) {
      const ref = orca.notification(message.method, message.params, 0);
      const localReport = observe(message.method, message.params);
      if (ref?.end?.hookBlock) {
        assert.equal(ref.turn, promptId);
        assert.equal(localReport.failure.code, "MODEL_RESPONSE_REFUSED");
        blocked.push("notification");
      }
    } else {
      assert.equal(message.id, request.id);
      assert.equal(message.result.stopReason, "cancelled");
      assert.ok(orca.hookBlock(message.result._meta));
      const report = observe("yomni/completed", message.result);
      assert.equal(report.failure.operation, "cli.grok.hook-denied");
      assert.ok(
        !JSON.stringify(report).includes(
          message.result._meta.cancellationContext.reason,
        ),
      );
      blocked.push("receipt");
    }
  }
  assert.deepEqual(blocked, ["notification", "receipt"]);
  let usageCases = 0;
  for (const method of [
    "_x.ai/session_notification",
    "x.ai/session/update",
    "session/update",
  ]) {
    for (const currentModelId of ["a", "b", "missing"]) {
      const models = {
        currentModelId,
        availableModels: [
          { modelId: "a", _meta: { totalContextTokens: 400 } },
          { modelId: "b", _meta: { totalContextTokens: 500 } },
        ],
      };
      const watch = target.turn(scope);
      watch("x.ai/models/update", models);
      const params = {
        sessionId,
        update: {
          sessionUpdate: "response_completed",
          usage: {
            input_tokens: 18,
            cache_read_input_tokens: 3,
            cache_creation_input_tokens: 7,
            output_tokens: 2,
          },
        },
      };
      const ref = orca.notification(method, params, 0).usage.used.usage;
      const usage = watch(method, params).context;
      assert.equal(usage.inputBudget, orca.contextWindow(models));
      assert.equal(usage.inputTokens, contextTokensFromUsage(ref));
      assert.equal(usage.usage.outputTokens, ref.outputTokens);
      usageCases++;
    }
  }
  for (const method of ["_x.ai/exit_plan_mode", "x.ai/exit_plan_mode"]) {
    const params = {
      sessionId,
      toolCallId: "plan",
      planContent: "  Review results  ",
    };
    const ref = orca.settleRequest(method, params);
    const actual = target.settle(method, params);
    assert.equal(actual.reply.outcome, ref.reply.outcome);
    assert.equal(actual.text, ref.plan);
  }
  return { file, frames: rows.length, blocked, usageCases, plans: 2 };
}
