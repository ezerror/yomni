import { describe, expect, it, vi } from "vitest";
import type { ChatMessage, RunId, SessionId } from "@modera/contracts";
import { RunStreamProjector } from "../apps/desktop/src/main/services/run-stream-projector";

const sessionId = "session" as SessionId;
const runId = "run" as RunId;
const user = {
  id: "user",
  role: "user",
  content: "question",
  createdAt: new Date(0).toISOString(),
} satisfies ChatMessage;

function harness(external = false) {
  const order: string[] = [];
  const store = {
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
  const acceptExternalTool = vi.fn(async () => {
    order.push("external-tool");
  });
  const projector = new RunStreamProjector(
    sessionId,
    runId,
    "model",
    [user],
    external,
    store as never,
    publish,
    acceptExternalTool,
  );
  return { projector, order, store, publish, acceptExternalTool };
}

describe("RunStreamProjector", () => {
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
