import { describe, expect, it, vi } from "vitest";
import type { ModelAdapter, RunId, SessionId } from "@modera/contracts";
import { observationGenerator } from "../apps/desktop/src/main/services/observation-generation";

const scope = {
  sessionId: "session" as SessionId,
  runId: "run" as RunId,
  projectId: "project",
};

describe("observationGenerator", () => {
  it("generates text without exposing tools and reports usage", async () => {
    const usage = { inputTokens: 2, outputTokens: 1 };
    const adapter: ModelAdapter = {
      async *stream(request) {
        expect(request.tools).toEqual([]);
        expect(request.projectId).toBe("project");
        expect(request.messages[0]?.content).toBe("extract");
        yield { type: "text-delta", text: "result" };
        yield { type: "completed", usage };
      },
    };
    const onUsage = vi.fn();
    const signal = new AbortController().signal;
    expect(
      await observationGenerator(adapter, scope, signal)(
        "extract",
        signal,
        onUsage,
      ),
    ).toBe("result");
    expect(onUsage).toHaveBeenCalledWith(usage);
  });

  it("rejects tool calls and excessive output", async () => {
    const signal = new AbortController().signal;
    const tools: ModelAdapter = {
      async *stream() {
        yield { type: "tool-call", id: "tool", name: "shell", input: {} };
      },
    };
    await expect(
      observationGenerator(tools, scope, signal)("extract", signal),
    ).rejects.toThrow("cannot execute tools");
    const longOutput: ModelAdapter = {
      async *stream() {
        yield { type: "text-delta", text: "x".repeat(12_001) };
      },
    };
    await expect(
      observationGenerator(longOutput, scope, signal)("extract", signal),
    ).rejects.toThrow("budget exceeded");
  });

  it("honors cancellation before returning streamed text", async () => {
    const source = new AbortController();
    const adapter: ModelAdapter = {
      async *stream() {
        source.abort();
        yield { type: "text-delta", text: "discard" };
      },
    };
    await expect(
      observationGenerator(
        adapter,
        scope,
        source.signal,
      )("extract", new AbortController().signal),
    ).rejects.toThrow();
  });
});
