import { afterEach, expect, it, vi } from "vitest";
import type { ConversationWorkflowSnapshot } from "@yomni/contracts/conversation-workflow";
import { createConversationView } from "../ui/features/chat/conversation-view";
import { reconcileConversation } from "../ui/features/chat/stable-messages";

const saved = (id: string) => ({ id, messages: [] }) as unknown as ConversationWorkflowSnapshot;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("keeps sidebar suggestions separate from selection and ignores stale or competing suggestions", () => {
  const view = createConversationView();
  const current = saved("current");
  const next = saved("next");
  view.publish(current, true, false);
  const listener = vi.fn();
  const stop = view.onIntent(listener);
  const hover = new AbortController();
  view.suggest(current.id, hover.signal);
  const close = view.openEditor("other");
  view.suggest(next.id, hover.signal);
  close();
  expect(listener).not.toHaveBeenCalled();
  view.suggest(next.id, hover.signal);
  expect(listener).toHaveBeenCalledWith(next.id, hover.signal);
  expect(view.getSnapshot().active).toBe(current);
  expect(view.getStage()).toBeUndefined();
  hover.abort();
  view.suggest(next.id, hover.signal);
  stop();
  view.suggest(next.id, new AbortController().signal);
  expect(listener).toHaveBeenCalledTimes(1);
});

it("waits for the empty editor without requiring a mounted status bar", async () => {
  const view = createConversationView();
  const first = saved("first");
  const next = saved("next");
  view.publish(first, true, false);
  const ready = vi.fn();
  const preparing = view.prepare(next).then(ready);
  expect(view.getStage()?.active).toBe(next);
  await Promise.resolve();
  expect(ready).not.toHaveBeenCalled();
  expect(view.getSnapshot().active).toBe(first);
  view.settleChat(next);
  await preparing;
  expect(view.getSnapshot().active).toBe(first);
  expect(view.isReady(next)).toBe(true);
  view.publish(next, true, true);
  expect(view.getStage()).toBeUndefined();
  expect(view.getSnapshot().active).toBe(next);
});

it("waits for the exact pane with its controls even when it has messages", async () => {
  const view = createConversationView();
  const next = {
    ...saved("next"),
    messages: [{ id: "m", role: "user" as const, content: "Saved", createdAt: "" }],
  };
  const ready = vi.fn();
  const preparing = view.prepare(next).then(ready);
  view.settleChat({ ...next });
  await Promise.resolve();
  expect(ready).not.toHaveBeenCalled();
  expect(view.isReady(next)).toBe(false);
  view.settleChat(next);
  await preparing;
  expect(ready).toHaveBeenCalledOnce();
  view.forgetChat(next);
  expect(view.isReady(next)).toBe(false);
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
  await Promise.resolve();
  expect(ready).not.toHaveBeenCalled();
  view.settleChat(latest);
  await current;
  expect(view.isReady(latest)).toBe(true);
});

it("requires a fresh editor when returning from a terminal", async () => {
  vi.useFakeTimers();
  const view = createConversationView();
  const conversation = saved("first");
  const detach = view.attachSurface();
  view.settleChat(conversation);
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

  view.forgetChat(conversation);
  expect(view.isReady(conversation)).toBe(false);
  detachRestored();
});

it("publishes the dock with its conversation and resumes deferral after the last dock detaches", () => {
  vi.stubGlobal("document", { hidden: false });
  vi.stubGlobal("requestAnimationFrame", vi.fn());
  const view = createConversationView();
  const needsDock = () => true;
  const detach = view.attachDock(needsDock);
  const second = view.attachDock(needsDock);
  detach();
  const first = saved("first");
  view.publish(first, true, true);
  expect(view.getDock().active).toBe(first);
  expect(view.getBackground().active).toBeNull();
  second();
  view.publish(saved("next"), true, true);
  expect(view.getDock().active).toBe(first);
  expect(requestAnimationFrame).toHaveBeenCalledOnce();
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

it("moves a visible dock and status actions synchronously without waking other subscriptions", async () => {
  vi.useFakeTimers();
  let paint: FrameRequestCallback | undefined;
  vi.stubGlobal("document", { hidden: false });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { paint = callback; });
  const view = createConversationView();
  const release = view.attachDock();
  const first = saved("first");
  view.publish(first, true, false);
  const background = vi.fn();
  const seen: string[] = [];
  view.subscribeDock(() => seen.push(view.getDock().active!.id));
  view.subscribeBackground(background);
  view.publish(saved("second"), true, true);
  view.publish(saved("third"), true, true);
  expect(seen).toEqual(["second", "third"]);
  expect(background).not.toHaveBeenCalled();
  expect(view.getBackground().active).toBe(first);
  paint?.(performance.now());
  await vi.runOnlyPendingTimersAsync();
  expect(background).toHaveBeenCalledOnce();
  expect(view.getBackground().active?.id).toBe("third");
  expect(seen).toEqual(["second", "third"]);
  release();
  view.publish(first, true, true);
  expect(view.getDock().active?.id).toBe("third");
  paint?.(performance.now());
  await vi.runOnlyPendingTimersAsync();
  expect(view.getDock().active).toBe(first);
});

it("reuses a loaded view when the durable and run revisions are unchanged", () => {
  const loaded = { ...saved("saved"), recordRevision: 4, runRevision: 2 };
  expect(reconcileConversation(loaded, { ...loaded })).toBe(loaded);
  const updated = { ...loaded, runRevision: 3 };
  expect(reconcileConversation(loaded, updated)).not.toBe(loaded);
});

it("does not let a superseded read release a newer editor for the same session", () => {
  const view = createConversationView();
  const detach = view.attachSurface();
  const release = view.openEditor("first");
  view.cancelPreparation();
  expect(view.getOpeningEditor()).toBeUndefined();
  view.openEditor("first");
  release();
  expect(view.getOpeningEditor()).toBe("first");
  detach();
  expect(view.getOpeningEditor()).toBeUndefined();
});

it("publishes immediately only when leaving or entering a relevant dock", () => {
  vi.stubGlobal("document", { hidden: false });
  vi.stubGlobal("requestAnimationFrame", vi.fn());
  const view = createConversationView();
  const detach = view.attachDock(id => id === "docked");
  const plain = saved("plain");
  const docked = saved("docked");
  const next = saved("next");
  view.publish(plain, true, true);
  expect(view.getDock().active).toBeNull();
  view.publish(docked, true, true);
  expect(view.getDock().active).toBe(docked);
  view.publish(next, true, true);
  expect(view.getDock().active).toBe(next);
  view.publish(plain, true, true);
  expect(view.getDock().active).toBe(next);
  detach();
});
