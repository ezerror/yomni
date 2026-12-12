import { expect, it, vi } from "vitest";
import type { RunId } from "@yomni/contracts";
import type { ConversationWorkflowSnapshot } from "@yomni/contracts/conversation-workflow";
import { retractEarlySend } from "../ui/features/chat/retract-early-send";

const runId = "run" as RunId;
const messages = [
  { id: "input", role: "user", content: "original", createdAt: "" },
] as const;
const snapshot = (status: "cancelled" | "running") =>
  ({
    messages,
    run: { runId, status, startMessageId: "input" },
  }) as ConversationWorkflowSnapshot;

it("waits for cancellation before persisting a draft and consuming the exact input", async () => {
  const order: string[] = [];
  const read = vi
    .fn()
    .mockResolvedValueOnce(snapshot("running"))
    .mockResolvedValueOnce(snapshot("cancelled"));
  await expect(
    retractEarlySend({
      runId,
      requestCancellation: async () => {
        order.push("cancel");
      },
      read,
      wait: async () => {
        order.push("wait");
      },
      current: () => true,
      stage: () => {
        order.push("draft");
        return () => {
          order.push("undo");
        };
      },
      consume: async (id) => {
        order.push(id);
        return true;
      },
    }),
  ).resolves.toBe(true);
  expect(order).toEqual(["cancel", "wait", "draft", "input"]);
});

it("preserves the existing draft or removes only its own tentative restoration on a conflict", async () => {
  const consume = vi.fn(async () => false);
  const undo = vi.fn();
  const stage = vi
    .fn()
    .mockReturnValueOnce(undefined)
    .mockReturnValueOnce(undo);
  const options = {
    runId,
    requestCancellation: async () => true,
    read: async () => snapshot("cancelled"),
    current: () => true,
    consume,
    stage,
  };
  expect(await retractEarlySend(options)).toBe(false);
  expect(consume).not.toHaveBeenCalled();
  expect(await retractEarlySend(options)).toBe(false);
  expect(consume).toHaveBeenCalledExactlyOnceWith("input");
  expect(undo).toHaveBeenCalledOnce();
});

it("refuses to remove history still referenced by pending observations", async () => {
  const stage = vi.fn();
  const consume = vi.fn();
  const observation = {
    runId: "previous" as RunId, startMessageId: "earlier", endMessageId: "input",
    selection: { profileId: "model", model: "test", reasoningEffort: "none" as const },
  };
  const recalled = await retractEarlySend({
    runId,
    requestCancellation: async () => true,
    read: async () => ({
      ...snapshot("cancelled"),
      messages: [{ ...messages[0], id: "earlier" }, ...messages],
      pendingObservations: [observation],
    }),
    current: () => true,
    stage,
    consume,
  });
  expect(recalled).toBe(false);
  expect(stage).not.toHaveBeenCalled();
  expect(consume).not.toHaveBeenCalled();
});

it("keeps the cancelled record when input was queued or the user switches conversations", async () => {
  const stage = vi.fn();
  const consume = vi.fn();
  const options = {
    runId,
    requestCancellation: async () => true,
    read: async () => ({ ...snapshot("cancelled"), pendingInputs: messages }),
    current: () => true,
    consume,
    stage,
  };
  expect(await retractEarlySend(options)).toBe(false);
  let current = true;
  expect(
    await retractEarlySend({
      ...options,
      current: () => current,
      read: async () => {
        current = false;
        return snapshot("cancelled");
      },
    }),
  ).toBe(false);
  expect(stage).not.toHaveBeenCalled();
  expect(consume).not.toHaveBeenCalled();
});
