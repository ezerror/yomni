import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { AgentLoop } from "./runtime";
import {
  ModelLimitError,
  ModelStreamInterruptedError,
  type ModelAdapter,
  type ModelRequest,
} from "@anypal/contracts";

import { ToolExecutor, ToolRegistry } from "@anypal/tool-runtime";
import type {
  ChatMessage,
  ContextCheckpoint,
  RunId,
  SessionId,
} from "../../../../packages/contracts/src/index";

const request = {
  sessionId: "evaluation" as SessionId,
  runId: "evaluation" as RunId,
  signal: new AbortController().signal,
  tools: [],
};
const instruction =
  "Create the change; keep mechanism and plugin commits separate; never push.";
const first: ChatMessage = {
  id: "user",
  role: "user",
  content: instruction,
  createdAt: new Date(0).toISOString(),
};
const bytes = (input: ModelRequest) =>
  Buffer.byteLength(JSON.stringify(input.messages), "utf8");

async function longTask(compaction: boolean) {
  const registry = new ToolRegistry();
  registry.register("fixture", {
    definition: {
      id: "inspect",
      title: "Inspect",
      description: "fixture",
      inputSchema: {},
      requiredPermissions: [],
    },
    execute: async (input) => ({
      step: input,
      content: "fixture evidence ".repeat(350),
    }),
  });
  let round = 0,
    summaries = 0,
    inputBytes = 0,
    peakBytes = 0;
  const model: ModelAdapter = {
    async *stream(input) {
      const size = bytes(input);
      inputBytes += size;
      peakBytes = Math.max(peakBytes, size);
      if (input.messages[0]?.id === "handoff-policy") {
        summaries++;
        yield {
          type: "text-delta",
          text: "Fixture handoff: inspection continues; retain user constraints.",
        };
      } else {
        assert(
          input.messages.some(
            (message) =>
              message.role === "user" && message.content === instruction,
          ),
          "User requirement lost",
        );
        if (round < 28)
          yield {
            type: "tool-call",
            id: `call${round}`,
            name: "inspect",
            input: { round: round++ },
          };
        else yield { type: "text-delta", text: "Fixture complete" };
      }
      // Deliberately synthetic accounting; this is not a provider tokenizer.
      yield {
        type: "completed",
        usage: { inputTokens: Math.ceil(size / 4), outputTokens: 20 },
      };
    },
  };
  const history = [first];
  let checkpoint: ContextCheckpoint | undefined;
  let totalSyntheticTokens = 0;
  const started = performance.now();
  const loop = new AgentLoop({
    model,
    executor: new ToolExecutor(registry, async () => true),
    context: { inputBudget: compaction ? 48_000 : 2_000_000 },
  });
  for await (const event of loop.run({ ...request, messages: history })) {
    if (event.type === "messages") history.push(...event.messages);
    if (event.type === "context-compacted") checkpoint = event.checkpoint;
    if (event.type === "completed")
      totalSyntheticTokens =
        (event.usage?.inputTokens ?? 0) + (event.usage?.outputTokens ?? 0);
  }
  assert.equal(round, 28);
  assert.equal(history.filter((message) => message.role === "tool").length, 28);
  const beforeResume = summaries;
  const inputBytesBeforeResume = inputBytes;
  const elapsedMs = Math.round(performance.now() - started);
  if (compaction) {
    assert(checkpoint);
    for await (const _ of new AgentLoop({ model }).run({
      ...request,
      messages: history,
      contextCheckpoint: checkpoint,
    })) {
      /* resume */
    }
    assert.equal(
      summaries,
      beforeResume,
      "Saved checkpoint should avoid repeated compression",
    );
  }
  return {
    scenario: compaction ? "long-task-compaction" : "long-task-full-history",
    completedRounds: round,
    summaryCalls: summaries,
    inputBytesBeforeResume,
    peakRequestBytes: peakBytes,
    syntheticTokensBeforeResume: totalSyntheticTokens,
    elapsedMs,
    checkpointReused: compaction,
  };
}

async function scheduling(parallel: boolean) {
  let active = 0,
    peak = 0,
    finished = 0;
  const registry = new ToolRegistry();
  registry.register("fixture", {
    definition: {
      id: "read",
      title: "Read",
      description: "fixture",
      inputSchema: {},
      requiredPermissions: [],
      ...(parallel ? { concurrency: "independent-read" as const } : {}),
    },
    async execute(input) {
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 25));
      active--;
      finished++;
      return input;
    },
  });
  let turn = 0;
  const model: ModelAdapter = {
    async *stream(input) {
      if (!turn++)
        for (let i = 0; i < 8; i++)
          yield { type: "tool-call", id: `c${i}`, name: "read", input: { i } };
      else
        assert.deepEqual(
          input.messages
            .filter((message) => message.role === "tool")
            .map((message) => message.toolCallId),
          Array.from({ length: 8 }, (_, i) => `c${i}`),
        );
      yield { type: "completed" };
    },
  };
  const started = performance.now();
  for await (const _ of new AgentLoop({
    model,
    executor: new ToolExecutor(registry, async () => true),
  }).run({ ...request, messages: [first] })) {
    /* consume */
  }
  assert.equal(finished, 8);
  assert.equal(peak, parallel ? 4 : 1);
  return {
    scenario: parallel ? "parallel-reads" : "serial-reads",
    completedTools: finished,
    peakConcurrency: peak,
    elapsedMs: Math.round(performance.now() - started),
  };
}

async function recoveryFaults() {
  let textCalls = 0;
  const textModel: ModelAdapter = {
    async *stream() {
      textCalls++;
      if (textCalls === 1) {
        yield {
          type: "text-delta",
          text: "Recovered prefix with enough bytes. ",
        };
        throw new ModelStreamInterruptedError("text-partial", "fixture reset", {
          inputTokens: 10,
          outputTokens: 4,
        });
      }
      yield { type: "text-delta", text: "Finished." };
      yield { type: "completed", usage: { inputTokens: 20, outputTokens: 3 } };
    },
  };
  let recoveredUsage = 0;
  for await (const event of new AgentLoop({ model: textModel }).run({
    ...request,
    messages: [first],
  }))
    if (event.type === "completed")
      recoveredUsage =
        (event.usage?.inputTokens ?? 0) + (event.usage?.outputTokens ?? 0);
  assert.equal(textCalls, 2);
  assert.equal(recoveredUsage, 37);

  let unsafeCalls = 0;
  const unsafeModel: ModelAdapter = {
    async *stream() {
      unsafeCalls++;
      throw new ModelStreamInterruptedError(
        "tool-arguments-partial",
        "fixture reset",
      );
    },
  };
  await assert.rejects(async () => {
    for await (const _ of new AgentLoop({ model: unsafeModel }).run({
      ...request,
      messages: [first],
    })) {
      /* consume */
    }
  });
  assert.equal(unsafeCalls, 1);

  let boundedCalls = 0;
  const boundedModel: ModelAdapter = {
    async *stream() {
      boundedCalls++;
      if (boundedCalls === 1)
        throw new ModelLimitError("context", "fixture context rejection");
      yield { type: "text-delta", text: "Partial after context retry." };
      throw new ModelStreamInterruptedError("text-partial", "fixture reset");
    },
  };
  await assert.rejects(async () => {
    for await (const _ of new AgentLoop({ model: boundedModel }).run({
      ...request,
      messages: [first],
      recovery: (() => {
        let used = 0;
        return {
          limit: 1,
          get used() {
            return used;
          },
          tryConsume() {
            if (used >= 1) return false;
            used++;
            return true;
          },
          resetAfterSuccess() {
            used = 0;
          },
        };
      })(),
    })) {
      /* consume */
    }
  });
  assert.equal(boundedCalls, 2);

  return {
    scenario: "recovery-faults",
    textCalls,
    unsafeToolCalls: unsafeCalls,
    sharedBudgetCalls: boundedCalls,
    recoveredProviderTokens: recoveredUsage,
  };
}

async function main() {
  const results = [
    await longTask(false),
    await longTask(true),
    await scheduling(false),
    await scheduling(true),
    await recoveryFaults(),
  ];
  const report = {
    generatedAt: new Date().toISOString(),
    methodology:
      "Deterministic fake-model runtime regression. Bytes and synthetic token counts are not provider usage, semantic accuracy or real cost savings. Full-history comparison uses the current runtime with compression disabled by a large budget, not a historical release.",
    results,
  };
  await mkdir("artifacts/agent-eval", { recursive: true });
  await writeFile(
    "artifacts/agent-eval/latest.json",
    JSON.stringify(report, null, 2),
  );
  console.table(results);
  console.log(
    "All invariants passed. Report: artifacts/agent-eval/latest.json",
  );
}
void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
