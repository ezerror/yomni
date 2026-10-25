import { it, expect, vi } from "vitest";
import { RunService } from "./fixtures/default-agent";
import type { Conversation, SessionId } from "@anypal/contracts";

it("bounds manual evidence, isolates projects, rejects duplicates and cancels deletion", async () => {
  const sessionId = "s" as SessionId;
  const conversation = {
    id: sessionId,
    projectId: "p",
    title: "Test",
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
    messages: Array.from({ length: 20 }, (_, i) => ({
      id: String(i),
      role: i % 2 ? "assistant" : "user",
      content: `message ${i}`,
      createdAt: "2026-01-01",
    })),
  } as Conversation;
  const resolve = vi.fn(async () => ({}));
  const service = new RunService(
    { get: async () => conversation } as never,
    { resolve } as never,
    {} as never,
    () => {},
    () => ({
      async *stream(input) {
        expect(input.tools).toEqual([]);
        yield { type: "text-delta", text: "result" };
        yield { type: "completed" };
      },
    }),
  );
  const context = {
    projectId: "p",
    sessionId,
    runId: "ui",
    signal: new AbortController().signal,
  };
  const selection = {
    profileId: "profile",
    model: "model",
    reasoningEffort: "none" as const,
  };
  const deliver = vi.fn(async () => "done" as const);
  await expect(
    service.requestObservation(
      "plugin",
      { ...context, projectId: "other" },
      selection,
      deliver,
    ),
  ).rejects.toThrow("unavailable");
  expect(resolve).not.toHaveBeenCalled();
  let entered!: () => void;
  const started = new Promise<void>((r) => {
    entered = r;
  });
  const task = service.requestObservation(
    "plugin",
    context,
    selection,
    async (event, generate, signal) => {
      expect(event.trigger).toBe("manual");
      expect(event.messages).toHaveLength(12);
      expect(event.messages[0]!.id).toBe("8");
      expect(await generate("extract", signal)).toBe("result");
      entered();
      await new Promise<void>((r) =>
        signal.addEventListener("abort", () => r(), { once: true }),
      );
      signal.throwIfAborted();
      return "done";
    },
  );
  await started;
  await expect(
    service.requestObservation("plugin", context, selection, deliver),
  ).rejects.toThrow("already running");
  service.cancelSession(sessionId);
  await expect(task).rejects.toThrow();
  await service.requestObservation("plugin", context, selection, deliver);
  expect(deliver).toHaveBeenCalledOnce();
});
