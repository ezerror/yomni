import { afterEach, expect, it, vi } from "vitest";
import type { ConversationWorkflowSnapshot } from "@yomni/contracts/conversation-workflow";
import { createConversationView } from "../ui/features/chat/conversation-view";
import { reconcileConversation } from "../ui/features/chat/stable-messages";

const saved = (id: string) => ({ id, messages: [] }) as unknown as ConversationWorkflowSnapshot;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("waits for all controls when no saved transcript can be shown", async () => {
  const view = createConversationView();
  const first = saved("first");
  const next = saved("next");
  view.publish(first, true, false);
  const ready = vi.fn();
  const preparing = view.prepare(next).then(ready);
  expect(view.getStage()?.active).toBe(next);
  view.presentTranscript(next);
  view.settleChat(next);
  await Promise.resolve();
  expect(ready).not.toHaveBeenCalled();
  expect(view.getSnapshot().active).toBe(first);
  view.settleStatus(next.id);
  await preparing;
  expect(view.getSnapshot().active).toBe(first);
  expect(view.isReady(next)).toBe(true);
  view.publish(next, true, true);
  expect(view.getStage()).toBeUndefined();
  expect(view.getSnapshot().active).toBe(next);
});

it("presents a usable transcript before optional controls without marking the pane reusable", async () => {
  const view = createConversationView();
  const next = {
    ...saved("next"),
    messages: [{ id: "m", role: "user" as const, content: "Saved", createdAt: "" }],
  };
  const ready = vi.fn();
  const preparing = view.prepare(next).then(ready);
  const stale = { ...next };
  view.presentTranscript(stale);
  expect(view.canPresent(stale)).toBe(false);
  await Promise.resolve();
  expect(ready).not.toHaveBeenCalled();
  view.presentTranscript(next);
  await preparing;
  view.publish(next, true, false);
  expect(view.getSnapshot().active).toBe(next);
  expect(view.canPresent(next)).toBe(true);
  expect(view.isReady(next)).toBe(false);
  view.settleStatus(next.id);
  expect(view.isReady(next)).toBe(false);
  view.settleChat(next);
  expect(view.isReady(next)).toBe(true);
  view.forgetChat(next);
  expect(view.canPresent(next)).toBe(false);
});

it("drops a cancelled preparation and ignores readiness from the older snapshot", async () => {
  const view = createConversationView();
  const stale = saved("next");
  const latest = saved("next");
  const abort = new AbortController();
  const preparing = view.prepare(stale, abort.signal);
  abort.abort();
  await expect(preparing).rejects.toMatchObject({ name: "AbortError" });
  expect(view.getStage()).toBeUndefined();
  const ready = vi.fn();
  const current = view.prepare(latest).then(ready);
  view.settleChat(stale);
  view.settleStatus(latest.id);
  await Promise.resolve();
  expect(ready).not.toHaveBeenCalled();
  view.settleChat(latest);
  await current;
  expect(view.isReady(latest)).toBe(true);
});

it("keeps the mounted status bar ready when a terminal replaces the chat surface", async () => {
  vi.useFakeTimers();
  const view = createConversationView();
  const conversation = saved("first");
  const detach = view.attachSurface();
  view.settleChat(conversation);
  view.settleStatus(conversation.id);
  expect(view.isReady(conversation)).toBe(true);

  detach();
  expect(view.isReady(conversation)).toBe(false);
  const detachRestored = view.attachSurface();
  const ready = vi.fn();
  void view.prepare(conversation).then(ready);
  view.settleChat(conversation);
  await Promise.resolve();
  expect(ready).toHaveBeenCalledOnce();
  expect(view.isReady(conversation)).toBe(true);

  view.forgetStatus(conversation.id);
  expect(view.isReady(conversation)).toBe(false);
  detachRestored();
});

it("publishes the visible conversation before notifying the background workspace", async () => {
  vi.useFakeTimers();
  let paint: FrameRequestCallback | undefined;
  vi.stubGlobal("document", { hidden: false });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { paint = callback; });
  const view = createConversationView();
  const first = saved("first");
  const next = saved("next");
  view.publish(first, true, false);
  const visible = vi.fn();
  const background = vi.fn();
  view.subscribe(visible);
  view.subscribeBackground(background);
  view.publish(next, true, true);
  expect(visible).toHaveBeenCalledOnce();
  expect(background).not.toHaveBeenCalled();
  expect(view.getBackground().active).toBe(first);
  paint?.(performance.now());
  await vi.runOnlyPendingTimersAsync();
  expect(background).toHaveBeenCalledOnce();
  expect(view.getBackground().active).toBe(next);
});

it("reuses a loaded view when the durable and run revisions are unchanged", () => {
  const loaded = { ...saved("saved"), recordRevision: 4, runRevision: 2 };
  expect(reconcileConversation(loaded, { ...loaded })).toBe(loaded);
  const updated = { ...loaded, runRevision: 3 };
  expect(reconcileConversation(loaded, updated)).not.toBe(loaded);
});
