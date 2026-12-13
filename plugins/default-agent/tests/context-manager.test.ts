import { expect, it, vi } from "vitest";
import type {
  ChatMessage,
  ContextCheckpoint,
  RunId,
  SessionId,
} from "@yomni/contracts";
import {
  ContextManager,
  estimateContext,
  applyCheckpoint,
} from "../src/context-manager";

it("bounds serialized summary requests including escaped handoff text", async () => {
  const raw = [
    message("u", "user", "Keep facts"),
    ...Array.from({ length: 8 }, (_, i) =>
      message(`old${i}`, "assistant", 'quoted "code" '.repeat(600)),
    ),
    ...Array.from({ length: 6 }, (_, i) =>
      message(`tail${i}`, "assistant", "recent"),
    ),
  ];
  let requests = 0;
  const model: ModelAdapter = {
    async *stream(input) {
      requests++;
      expect(estimateContext(input.messages)).toBeLessThanOrEqual(24000);
      yield { type: "text-delta", text: '"'.repeat(4000) };
      yield { type: "completed" };
    },
  };
  const result = await new ContextManager(model, {
    inputBudget: 16000,
    summaryInputBudget: 24000,
  }).prepare({ ...request, messages: raw });
  expect(requests).toBeGreaterThan(1);
  expect(result.checkpoint).toBeDefined();
});
import { AgentLoop } from "../src/agent-loop";
import {
  MODEL_INPUT_IMAGE_BUDGET,
  ModelLimitError,
  type ModelAdapter,
  type ModelRequest,
  type UserImageSelection,
} from "@yomni/contracts";
import { RecoveryBudget } from "../src/recovery-budget";

const request = {
  sessionId: "s" as SessionId,
  runId: "r" as RunId,
  tools: [],
  signal: new AbortController().signal,
};
const message = (
  id: string,
  role: ChatMessage["role"],
  content: string,
): ChatMessage => ({ id, role, content, createdAt: "2026-09-11" });
function history(): ChatMessage[] {
  return [
    message("user", "user", "Keep mechanism and plugin commits separate."),
    ...Array.from({ length: 14 }, (_, i) =>
      message(String(i), "assistant", "evidence ".repeat(1500)),
    ),
    message("correction", "user", "Do not push."),
    ...Array.from({ length: 6 }, (_, i) =>
      message(`tail${i}`, "assistant", "recent evidence"),
    ),
  ];
}
function summarizer(): { model: ModelAdapter; calls: number[] } {
  const calls: number[] = [];
  return {
    calls,
    model: {
      async *stream(input) {
        expect(input.tools).toEqual([]);
        calls.push(input.messages.length);
        yield {
          type: "text-delta",
          text: "Completed inspection. Preserve outstanding tasks.",
        };
        yield {
          type: "completed",
          usage: { inputTokens: 10, outputTokens: 5 },
        };
      },
    },
  };
}

it("budgets the planned image count and drops only unneeded historical uploads before inference", async () => {
  const raw = [
    message("old", "user", "Keep this earlier text"),
    message("current", "user", "Compare these two images"),
  ];
  const old = { attachmentIds: ["old-image"], includeInline: true };
  const current = { attachmentIds: ["first", "second"], includeInline: true };
  const selected = new Map<string, UserImageSelection>([
    ["old", old],
    ["current", current],
  ]);
  const protectedImages = new Map([
    ["old", { attachmentIds: [], includeInline: false }],
    ["current", current],
  ]);
  const forwarded: ModelRequest[] = [];
  const loop = new AgentLoop({
    model: {
      planUserImages: () => ({ selected, protected: protectedImages }),
      async *stream(input) {
        forwarded.push(input);
        yield { type: "text-delta", text: "Compared." };
        yield { type: "completed" };
      },
    },
    context: { inputBudget: 12_000 },
  });
  const events = [];
  for await (const event of loop.run({ ...request, messages: raw }))
    events.push(event);
  expect(forwarded).toHaveLength(1);
  expect(forwarded[0]?.userImages?.selected).toBe(protectedImages);
  expect(forwarded[0]?.messages.slice(-2)).toEqual(raw);
  expect(events.some((event) => event.type === "context-compacting")).toBe(
    false,
  );
  const usage = events.find(
    (event) => event.type === "context-usage" && event.phase === "start",
  );
  expect(usage).toMatchObject({
    inputTokens: estimateContext(forwarded[0]!.messages) + 8_192,
    breakdown: {
      parts: expect.arrayContaining([
        {
          category: "user",
          tokens: estimateContext(raw) - estimateContext([]) + 8_192,
        },
      ]),
    },
  });
});

it("reports the protected image budget before calling the model even with a trailing delegate report", async () => {
  const stream = vi.fn<ModelAdapter["stream"]>(async function* () {
    yield { type: "completed" };
  });
  const images = new Map([
    [
      "current",
      { attachmentIds: ["first", "second", "third"], includeInline: true },
    ],
  ]);
  const context = new ContextManager(
    {
      stream,
      planUserImages: () => ({ selected: images, protected: images }),
    },
    { inputBudget: 12_000 },
  );
  const report: ChatMessage = {
    ...message("delegation", "user", "Delegated result."),
    delegationReport: {
      name: "Fixture",
      status: "completed",
      report: "Complete",
      sessionId: request.sessionId,
      parentRunId: request.runId,
    },
  };
  await expect(
    context.prepare({
      ...request,
      messages: [
        message("current", "user", "Compare these three images"),
        report,
      ],
    }),
  ).rejects.toThrow(MODEL_INPUT_IMAGE_BUDGET);
  expect(stream).not.toHaveBeenCalled();
});

it("compacts without mutating history, preserving exact user requirements and recent context", async () => {
  const raw = history();
  const before = JSON.stringify(raw);
  const { model, calls } = summarizer();
  const result = await new ContextManager(model, {
    inputBudget: 12_000,
  }).prepare({ ...request, messages: raw });
  expect(result.checkpoint).toBeDefined();
  expect(JSON.stringify(raw)).toBe(before);
  expect(result.messages.filter((m) => m.role === "user")).toEqual(
    raw.filter((m) => m.role === "user"),
  );
  expect(result.messages.slice(-6)).toEqual(raw.slice(-6));
  expect(result.usages).toHaveLength(calls.length);
  const resumed = await new ContextManager(
    model,
    { inputBudget: 12_000 },
    result.checkpoint,
  ).prepare({ ...request, messages: raw });
  expect(resumed.checkpoint).toBeUndefined();
  expect(resumed.usages).toEqual([]);
});

it("does not pre-split a summary fragment that fits the serialized request budget", async () => {
  const { model, calls } = summarizer();
  await new ContextManager(model, {
    inputBudget: 12_000,
    summaryInputBudget: 24_000,
  }).prepare({ ...request, messages: history() });
  expect(calls).toHaveLength(1);
});

it("recovers from a smaller provider window and publishes a single checkpoint after fitting the tail", async () => {
  const latest = message("latest", "user", "Use this attachment. Do not push.");
  const raw = [
    ...history().slice(0, 10),
    latest,
    ...Array.from({ length: 6 }, (_, i) =>
      message(
        `recent${i}`,
        "assistant",
        `tail marker ${i}: ${"evidence ".repeat(1200)}`,
      ),
    ),
  ];
  const before = JSON.stringify(raw);
  const images = new Map([
    [latest.id, { attachmentIds: ["attachment"], includeInline: false }],
  ]);
  const sizes: number[] = [];
  const fragments: string[] = [];
  const main: ModelRequest[] = [];
  const events: import("../src/agent-loop").AgentEvent[] = [];
  const model: ModelAdapter = {
    planUserImages: () => ({ selected: images, protected: images }),
    async *stream(input) {
      const tokens = estimateContext(
        input.messages,
        input.tools,
        input.userImages,
      );
      const summary = input.messages[0]?.id === "handoff-policy";
      if (summary) {
        sizes.push(tokens);
        expect(input.tools).toEqual([]);
      } else {
        main.push(input);
      }
      if (tokens > 12_000)
        throw new ModelLimitError("context", "window exceeded");
      if (summary) {
        const { previousHandoff, transcriptFragment } = JSON.parse(
          input.messages[1]!.content,
        );
        expect(previousHandoff).toBe(
          fragments.length ? `Handoff ${fragments.length}` : "",
        );
        fragments.push(transcriptFragment);
        yield { type: "text-delta", text: `Handoff ${fragments.length}` };
      } else {
        yield { type: "text-delta", text: "Continued." };
      }
      yield { type: "completed" };
    },
  };
  const loop = new AgentLoop({
    model,
    context: { inputBudget: 16_000, summaryInputBudget: 16_000 },
  });
  for await (const event of loop.run({ ...request, messages: raw }))
    events.push(event);

  expect(sizes[0]).toBeGreaterThan(12_000);
  expect(sizes.slice(1).every((size) => size <= 12_000)).toBe(true);
  expect(fragments.at(-1)).toContain("tail marker 0");
  expect(main).toHaveLength(1);
  expect(main[0]?.messages).toContainEqual(latest);
  expect(main[0]?.userImages?.selected.get(latest.id)).toEqual(
    images.get(latest.id),
  );
  expect(main[0]?.messages).not.toContainEqual(raw.at(-6));
  expect(main[0]?.messages.at(-1)).toEqual(raw.at(-1));
  expect(
    events.filter(({ type }) => type === "context-compacted"),
  ).toHaveLength(1);
  expect(events.at(-1)?.type).toBe("completed");
  expect(JSON.stringify(raw)).toBe(before);
});

it.each([
  [1, 2],
  [10, 3],
])(
  "bounds context recovery when the shared limit is %i",
  async (limit, expectedRequests) => {
    const fault = new ModelLimitError("context", "window exceeded");
    const recovery = new RecoveryBudget(limit);
    const sizes: number[] = [];
    const context = new ContextManager(
      {
        async *stream(input) {
          expect(input.recovery).toBe(recovery);
          sizes.push(estimateContext(input.messages));
          throw fault;
        },
      },
      { inputBudget: 12_000 },
    );

    await expect(
      context.prepare({ ...request, messages: history(), recovery }),
    ).rejects.toBe(fault);
    expect(sizes).toHaveLength(expectedRequests);
    expect(sizes.slice(1).every((size, i) => size < sizes[i]!)).toBe(true);
    expect(recovery.used).toBe(expectedRequests - 1);
  },
);

it.each(["output limit", "context limit after a delta", "unrelated failure"])(
  "does not retry a summary on %s",
  async (failure) => {
    const recovery = new RecoveryBudget();
    const fault =
      failure === "unrelated failure"
        ? new Error("summary service unavailable")
        : new ModelLimitError(
            failure === "output limit" ? "output" : "context",
            failure,
          );
    const stream = vi.fn<ModelAdapter["stream"]>(async function* () {
      if (failure === "context limit after a delta")
        yield { type: "text-delta", text: "Partial." };
      throw fault;
    });
    const context = new ContextManager({ stream }, { inputBudget: 12_000 });

    await expect(
      context.prepare({ ...request, messages: history(), recovery }),
    ).rejects.toBe(fault);
    expect(stream).toHaveBeenCalledTimes(1);
    expect(recovery.used).toBe(0);
  },
);

it("keeps a pre-existing checkpoint after a smaller fragment completes and the summary is then cancelled", async () => {
  const raw = history();
  const checkpoint: ContextCheckpoint = {
    version: 1,
    throughMessageId: raw[3]!.id,
    summary: "Already persisted handoff",
    createdAt: "2026-09-11",
  };
  const controller = new AbortController();
  const cancellation = new Error("cancelled while retrying");
  let attempts = 0;
  const context = new ContextManager(
    {
      async *stream() {
        attempts++;
        if (attempts === 1)
          throw new ModelLimitError("context", "window exceeded");
        if (attempts === 3) {
          controller.abort(cancellation);
          throw new ModelLimitError(
            "context",
            "cancelled request returned a context error",
          );
        }
        yield { type: "text-delta", text: "Unpublished fragment" };
        yield { type: "completed" };
      },
    },
    { inputBudget: 12_000 },
    checkpoint,
  );

  await expect(
    context.prepare({ ...request, messages: raw, signal: controller.signal }),
  ).rejects.toBe(cancellation);
  const resumed = await context.prepare({
    ...request,
    messages: raw.slice(0, 4),
  });
  expect(attempts).toBe(3);
  expect(resumed.checkpoint).toBeUndefined();
  expect(resumed.messages).toEqual(
    applyCheckpoint(raw.slice(0, 4), checkpoint),
  );
});

it("never splits a tool call/result group at a checkpoint", async () => {
  const raw = history();
  const call = {
    ...message("call", "assistant", ""),
    toolCalls: [{ id: "c", name: "read", input: {} }],
  };
  raw.splice(raw.length - 7, 2, call, {
    ...message("result", "tool", "data"),
    toolCallId: "c",
  });
  const { model } = summarizer();
  const result = await new ContextManager(model, {
    inputBudget: 12_000,
  }).prepare({ ...request, messages: raw });
  expect(result.messages.find((m) => m.id === "call")).toEqual(call);
  expect(result.messages.find((m) => m.id === "result")?.toolCallId).toBe("c");
});

it("ignores a stale boundary instead of losing history", () => {
  const raw = history();
  const checkpoint: ContextCheckpoint = {
    version: 1,
    throughMessageId: "missing",
    summary: "stale",
    createdAt: "now",
  };
  expect(applyCheckpoint(raw, checkpoint)).toEqual(raw);
});

it("rejects an oversized latest requirement instead of silently truncating it", async () => {
  const { model, calls } = summarizer();
  const raw = history();
  raw.push(message("latest", "user", "requirement ".repeat(16000)));
  await expect(
    new ContextManager(model, { inputBudget: 12_000 }).prepare({
      ...request,
      messages: raw,
    }),
  ).rejects.toThrow("CONTEXT_PROTECTED_INPUT_TOO_LARGE");
  expect(calls).toHaveLength(0);
});

it("does not commit an interrupted or cancelled summary", async () => {
  const model: ModelAdapter = {
    async *stream() {
      yield { type: "text-delta", text: "partial" };
    },
  };
  await expect(
    new ContextManager(model, { inputBudget: 12_000 }).prepare({
      ...request,
      messages: history(),
    }),
  ).rejects.toThrow("COMPACTION_INCOMPLETE");
  const controller = new AbortController();
  controller.abort(new Error("cancelled"));
  await expect(
    new ContextManager(model, { inputBudget: 12_000 }).prepare({
      ...request,
      signal: controller.signal,
      messages: history(),
    }),
  ).rejects.toThrow("cancelled");
});

it("includes compaction usage and emits the checkpoint before resuming normal output", async () => {
  let summaries = 0;
  const model: ModelAdapter = {
    async *stream(input) {
      if (input.messages[0]?.id === "handoff-policy") {
        expect(events[0]?.type).toBe("context-compacting");
        summaries++;
        yield { type: "text-delta", text: "Retain outstanding constraints." };
        yield {
          type: "completed",
          usage: { inputTokens: 10, outputTokens: 2 },
        };
      } else {
        yield { type: "text-delta", text: "Continued." };
        yield {
          type: "completed",
          usage: { inputTokens: 20, outputTokens: 3 },
        };
      }
    },
  };
  const events: import("../src/agent-loop").AgentEvent[] = [];
  for await (const event of new AgentLoop({
    model,
    context: { inputBudget: 12_000 },
  }).run({ ...request, messages: history() }))
    events.push(event);
  expect(events[0]?.type).toBe("context-compacting");
  expect(events[1]?.type).toBe("context-compacted");
  expect(events.filter((e) => e.type === "text-delta")).toEqual([
    { type: "text-delta", text: "Continued." },
  ]);
  expect(events.at(-1)).toMatchObject({
    type: "completed",
    usage: {
      inputTokens: summaries * 10 + 20,
      outputTokens: summaries * 2 + 3,
    },
  });
});

it.each(["during the summary", "when the checkpoint is emitted"])(
  "persists steering accepted %s before the first ordinary request",
  async (arrival) => {
    const steer = message("steer", "user", "Do not run the fixture tool.");
    const pending: ChatMessage[] = [];
    const inputs: boolean[] = [];
    const prompts: (readonly ChatMessage[])[] = [];
    const events: import("../src/agent-loop").AgentEvent[] = [];
    const agent = new AgentLoop({
      context: { inputBudget: 12_000 },
      takeInput: async (finishing) => {
        inputs.push(finishing);
        return pending.splice(0);
      },
      model: {
        async *stream(input) {
          if (input.messages[0]?.id === "handoff-policy") {
            if (arrival === "during the summary") pending.push(steer);
            yield { type: "text-delta", text: "Historical summary." };
          } else {
            prompts.push(input.messages);
            expect(events.at(-2)).toEqual({
              type: "messages",
              messages: [steer],
            });
            yield { type: "text-delta", text: "Acknowledged." };
          }
          yield { type: "completed" };
        },
      },
    });

    for await (const event of agent.run({ ...request, messages: history() })) {
      events.push(event);
      if (
        arrival === "when the checkpoint is emitted" &&
        event.type === "context-compacted"
      ) {
        pending.push(steer);
      }
    }

    expect(inputs).toEqual([false, false, true]);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]?.filter(({ id }) => id === steer.id)).toEqual([steer]);
    expect(prompts[0]?.at(-1)).toEqual(steer);
    expect(prompts[0]?.some(({ id }) => id === "context-handoff")).toBe(true);
    expect(events.filter(({ type }) => type === "messages")).toEqual([
      { type: "messages", messages: [steer] },
    ]);
    expect(events.at(-1)?.type).toBe("completed");
  },
);

it("does not claim queued steering or start a prompt after cancellation at the checkpoint", async () => {
  const controller = new AbortController();
  const takeInput = vi.fn(async () => []);
  const { model } = summarizer();
  const agent = new AgentLoop({
    takeInput,
    model: {
      async *stream(input) {
        expect(input.messages[0]?.id).toBe("handoff-policy");
        yield* model.stream(input);
      },
    },
    context: { inputBudget: 12_000 },
  });
  const run = async () => {
    for await (const event of agent.run({
      ...request,
      signal: controller.signal,
      messages: history(),
    })) {
      if (event.type === "context-compacted")
        controller.abort(new Error("cancelled at checkpoint"));
    }
  };

  await expect(run()).rejects.toThrow("cancelled at checkpoint");
  expect(takeInput.mock.calls).toEqual([[false]]);
});

it("rechecks the context budget after persisting an oversized late steer", async () => {
  const steer = message("steer", "user", "requirement ".repeat(16_000));
  const pending: ChatMessage[] = [];
  const events: import("../src/agent-loop").AgentEvent[] = [];
  const { model } = summarizer();
  const agent = new AgentLoop({
    takeInput: async () => pending.splice(0),
    model: {
      async *stream(input) {
        expect(input.messages[0]?.id).toBe("handoff-policy");
        yield* model.stream(input);
      },
    },
    context: { inputBudget: 12_000 },
  });
  const run = async () => {
    for await (const event of agent.run({ ...request, messages: history() })) {
      events.push(event);
      if (event.type === "context-compacted") pending.push(steer);
    }
  };

  await expect(run()).rejects.toThrow("CONTEXT_PROTECTED_INPUT_TOO_LARGE");
  expect(events.filter(({ type }) => type === "messages")).toEqual([
    { type: "messages", messages: [steer] },
  ]);
});
