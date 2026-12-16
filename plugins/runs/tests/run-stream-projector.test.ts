import { describe, expect, it, vi } from "vitest";
import type { ChatMessage, RunId, SessionId } from "@yomni/contracts";
import { RunStreamProjector } from "../src/run-stream-projector";
import { RunPersistence } from "../src/run-persistence";

const sessionId = "session" as SessionId;
const runId = "run" as RunId;
const user = {
  id: "user",
  role: "user",
  content: "question",
  createdAt: new Date(0).toISOString(),
} satisfies ChatMessage;

function harness(external = false, persistCheckpoint = true) {
  const order: string[] = [];
  const store = {
    get: vi.fn(),
    updateRunDraft: vi.fn(async () => {
      order.push("draft");
    }),
    saveToolExecution: vi.fn(async () => {
      order.push("tool-store");
    }),
    saveContextCheckpoint: vi.fn(async () => {
      order.push("checkpoint");
    }),
    appendToolTurn: vi.fn(async () => {
      order.push("messages-store");
    }),
  };
  const publish = vi.fn(async (event) => {
    order.push(event.type);
  });
  const notify = vi.fn();
  const flush = vi.fn(async (_sessionId?: SessionId) => {});
  const acceptExternalTool = vi.fn(async () => {
    order.push("external-tool");
  });
  const record = vi.fn();
  const projector = new RunStreamProjector(
    sessionId,
    runId,
    "model",
    [user],
    external,
    store as never,
    { publish, notify, flush },
    acceptExternalTool,
    persistCheckpoint,
    new RunPersistence(record),
  );
  return {
    projector,
    order,
    record,
    store,
    publish,
    notify,
    flush,
    acceptExternalTool,
  };
}

describe("RunStreamProjector", () => {
  it("persists the observed duration of each reasoning item without emitting empty rows", async () => {
    const { projector, store, publish } = harness(true);
    const clock = vi.spyOn(performance, "now");
    const thought = { type: "activity-message", id: "once", order: 0, kind: "reasoning" } as const;
    try {
      clock.mockReturnValue(200);
      await projector.accept({ ...thought, text: "", done: false });
      expect(publish).not.toHaveBeenCalled();
      clock.mockReturnValue(1600);
      await projector.accept({ ...thought, text: "Check assumptions", done: false });
      clock.mockReturnValue(2700);
      await projector.accept({ ...thought, text: "Check assumptions", done: true });
      expect(store.appendToolTurn).toHaveBeenCalledWith(sessionId, [
        expect.objectContaining({
          id: "run:activity:once",
          thinking: "Check assumptions",
          reasoning: expect.objectContaining({ durationMs: 2500 }),
        }),
      ]);
    } finally {
      clock.mockRestore();
    }
  });

  it("settles live journal events before tool dispatch persistence and surfaces a failed stream batch", async () => {
    const { projector, flush, store } = harness();
    await projector.accept({
      type: "tool-input-delta",
      id: "call",
      name: "write",
      delta: '{"path":',
    });
    expect(flush).not.toHaveBeenCalled();
    flush.mockRejectedValueOnce(new Error("journal disk unavailable"));
    await expect(
      projector.accept({
        type: "tool-started",
        call: { id: "call", name: "write", input: { path: "a" } },
      }),
    ).rejects.toThrow("journal disk unavailable");
    expect(store.saveToolExecution).not.toHaveBeenCalled();
  });
  it("keeps final replay blocks and clears them at stored tool or message boundaries", async () => {
    const { projector } = harness();
    const blocks = [{ type: "signed", signature: "opaque" }];
    await projector.accept({ type: "model-blocks", blocks });
    expect(projector.modelBlocks).toEqual(blocks);
    blocks[0]!.signature = "changed after emission";
    expect(projector.modelBlocks?.[0]?.signature).toBe("opaque");
    await projector.accept({
      type: "tool-round-prepared",
      assistant: { ...user, role: "assistant" },
    });
    expect(projector.modelBlocks).toBeUndefined();
    await projector.accept({ type: "model-blocks", blocks });
    await projector.accept({
      type: "messages",
      messages: [{ ...user, role: "assistant" }],
    });
    expect(projector.modelBlocks).toBeUndefined();
  });

  it("persists tools called during a native model stream without dropping its draft", async () => {
    const { projector, store } = harness(true);
    const assistant = { ...user, role: "assistant" as const };
    await projector.accept({ type: "text-delta", text: "I will look it up." });
    await projector.accept({ type: "thinking-delta", text: "Search first." });
    await projector.accept({
      type: "tool-round-prepared",
      assistant,
      preserveDraft: true,
    });
    await projector.accept({
      type: "messages",
      messages: [assistant],
      preserveDraft: true,
    });
    expect(projector.content).toBe("I will look it up.");
    expect(projector.thinking).toBe("Search first.");
    expect(store.saveToolExecution).toHaveBeenCalledOnce();
    expect(store.appendToolTurn).toHaveBeenCalledOnce();
  });

  it("shows the request estimate live and persists attribution with provider usage", async () => {
    const { projector, store, notify, publish } = harness();
    const breakdown = {
      estimatedTokens: 100,
      parts: [{ category: "skills" as const, tokens: 100 }],
    };
    await projector.accept({
      type: "context-usage",
      phase: "start",
      inputTokens: 100,
      inputBudget: 1000,
      breakdown,
    });
    expect(projector.metrics.snapshot().context?.breakdown).toEqual(breakdown);
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "run.metrics",
        metrics: expect.objectContaining({
          context: expect.objectContaining({ breakdown }),
        }),
      }),
    );
    expect(store.updateRunDraft).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    await projector.accept({
      type: "context-usage",
      phase: "end",
      inputTokens: 100,
      inputBudget: 1000,
      breakdown,
      usage: { inputTokens: 50, outputTokens: 5 },
    });
    expect(projector.metrics.snapshot().context).toMatchObject({
      breakdown,
      usage: { inputTokens: 50 },
    });
    expect(store.updateRunDraft).toHaveBeenCalledOnce();
    expect(publish).toHaveBeenCalledOnce();
    await projector.accept({
      type: "context-usage",
      phase: "start",
      inputTokens: 200,
      inputBudget: 1000,
    });
    expect(projector.metrics.snapshot().context?.breakdown).toBeUndefined();
  });
  it.runIf(process.platform === "win32")(
    "keeps streaming when a disposable draft remains locked and retries the next snapshot",
    async () => {
      const { projector, store, publish, record } = harness();
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const conflict = Object.assign(new Error("locked draft"), {
        code: "EPERM",
        syscall: "rename",
      });
      store.updateRunDraft
        .mockRejectedValueOnce(conflict)
        .mockRejectedValueOnce(conflict);
      try {
        for (let index = 0; index < 3; index++)
          await projector.accept({
            type: "context-usage",
            phase: "end",
            inputTokens: 10,
            inputBudget: 1000,
          });
        expect(store.updateRunDraft).toHaveBeenCalledTimes(3);
        expect(
          publish.mock.calls.filter(([event]) => event.type === "run.metrics"),
        ).toHaveLength(3);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(record.mock.calls.map(([event]) => event)).toMatchObject([
          {
            operation: "run.save.draft",
            level: "warn",
            code: "EPERM",
            syscall: "rename",
            attempt: 1,
          },
          { operation: "run.save.draft.recovered", level: "info", attempt: 3 },
        ]);
        expect(
          JSON.stringify([record.mock.calls, warn.mock.calls]),
        ).not.toContain("locked draft");
      } finally {
        warn.mockRestore();
      }
    },
  );
  it("does not swallow non-replacement draft persistence failures", async () => {
    const { projector, store } = harness();
    store.updateRunDraft.mockRejectedValueOnce(
      Object.assign(new Error("storage denied"), {
        code: "EACCES",
        syscall: "open",
      }),
    );
    await expect(
      projector.accept({
        type: "context-usage",
        phase: "end",
        inputTokens: 10,
        inputBudget: 1000,
      }),
    ).rejects.toThrow("storage denied");
  });
  it("publishes bounded presentation progress without persisting partial arguments", async () => {
    const { projector, store, publish } = harness();
    await projector.accept({
      type: "tool-input-delta",
      id: "call",
      name: "filesystem_create",
      delta: '{"path":"a.ts"',
      preview: { path: "a.ts", added: 2 },
    });
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "tool.input.delta",
        toolCallId: "call",
        deltaLength: 14,
        preview: { path: "a.ts", added: 2 },
      }),
    );
    expect(store.updateRunDraft).not.toHaveBeenCalled();
  });
  it("compiled-run compaction cannot overwrite the native-history checkpoint", async () => {
    const { projector, store, publish } = harness(false, false);
    await projector.accept({
      type: "context-compacted",
      checkpoint: {
        version: 1,
        throughMessageId: "user",
        summary: "Selected graph only",
        createdAt: "now",
      },
    });
    expect(store.saveContextCheckpoint).not.toHaveBeenCalled();
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({ type: "run.compaction", state: "completed" }),
    );
  });
  it("persists step messages before publishing and resets the visible draft", async () => {
    const { projector, order, store } = harness();
    await projector.accept({ type: "message-phase", phase: "commentary" });
    await projector.accept({ type: "text-delta", text: "temporary" });
    await projector.accept({ type: "thinking-delta", text: "thinking" });
    expect(projector.content).toBe("temporary");
    expect(projector.thinking).toBe("thinking");
    await projector.accept({ type: "messages", messages: [user] });
    expect(projector.content).toBe("");
    expect(projector.thinking).toBe("");
    expect(projector.phase).toBeUndefined();
    expect(store.appendToolTurn).toHaveBeenCalledWith(sessionId, [user]);
    expect(order.indexOf("messages-store")).toBeLessThan(
      order.indexOf("run.step.saved"),
    );
    expect(await projector.accept({ type: "completed" })).toBe(true);
  });

  it.each(["missing", "different", "unwritten"])(
    "checks the %s tool result after a timeout before retrying",
    async (state) => {
      const { projector, store, publish } = harness();
      const message = {
        ...user,
        id: "result",
        role: "tool" as const,
        toolCallId: "call",
      };
      store.saveToolExecution.mockRejectedValueOnce(
        Object.assign(new Error("private path"), { code: "TIMEOUT" }),
      );
      store.get.mockResolvedValue(
        state === "missing"
          ? null
          : {
              toolExecution: {
                runId,
                dispatched: ["call"],
                results:
                  state === "different"
                    ? [{ ...message, content: "other" }]
                    : [],
              },
            },
      );
      const saved = projector.accept({ type: "tool-finished", message });
      if (state === "unwritten") {
        await saved;
        expect(store.saveToolExecution).toHaveBeenCalledTimes(2);
        expect(store.saveToolExecution.mock.calls[1]).toEqual(
          store.saveToolExecution.mock.calls[0],
        );
        expect(publish).toHaveBeenCalledWith(
          expect.objectContaining({ type: "tool.finished" }),
        );
      } else {
        await expect(saved).rejects.toMatchObject({
          cause: { code: "CONFLICT" },
        });
        expect(store.saveToolExecution).toHaveBeenCalledOnce();
        expect(publish).not.toHaveBeenCalled();
      }
    },
  );

  it("checkpoints tool dispatch and result before publishing each event", async () => {
    const { projector, order } = harness();
    const call = { id: "call", name: "test", input: {} };
    await projector.accept({ type: "tool-started", call });
    await projector.accept({ type: "tool-finished", message: user });
    expect(order.indexOf("tool-store")).toBeLessThan(
      order.indexOf("tool.started"),
    );
    expect(order.lastIndexOf("tool-store")).toBeLessThan(
      order.indexOf("tool.finished"),
    );
  });

  it("accepts external tool events only for an external Agent", async () => {
    const event = {
      type: "external-tool",
      id: "tool",
      name: "example",
      status: "running",
    } as const;
    await expect(harness().projector.accept(event)).rejects.toThrow(
      "CLI connection",
    );
    const external = harness(true);
    expect(await external.projector.accept(event)).toBe(false);
    expect(external.acceptExternalTool).toHaveBeenCalledWith(event);
  });
});
