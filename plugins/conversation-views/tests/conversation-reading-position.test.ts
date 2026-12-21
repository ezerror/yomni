import { afterEach, expect, it, vi } from "vitest";
import {
  alignConversationEnd,
  conversationReadingPosition,
  isConversationEndScroll,
  rememberConversationReadingPosition,
  restoreConversationReadingPosition,
  visitTranscriptTarget,
} from "../ui/features/chat/conversation-reading-position";
import { transcriptFindScrollDelta } from "../ui/features/chat/conversation-source-target";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("keeps a diff match and its pager below the find bar when both fit", () => {
  const match = { top: 286, bottom: 301, left: 351, right: 455 };
  const controls = { top: -4, bottom: 24, left: 602, right: 676 };
  const bar = { top: 86, bottom: 124, left: 364, right: 700 };
  const view = { top: 80, bottom: 506 };
  const delta = transcriptFindScrollDelta(match, view, bar, controls);

  expect(controls.top - delta).toBeGreaterThan(bar.bottom);
  expect(match.bottom - delta).toBeLessThan(view.bottom);
});

it("places the match in the usable area when the pager is too far away", () => {
  const match = { top: 286, bottom: 301, left: 351, right: 455 };
  const controls = { top: -4, bottom: 24, left: 602, right: 676 };
  const bar = { top: 86, bottom: 124, left: 364, right: 700 };
  const view = { top: 80, bottom: 340 };

  const delta = transcriptFindScrollDelta(match, view, bar, controls);
  expect((match.top + match.bottom) / 2 - delta).toBe((bar.bottom + view.bottom) / 2);
});

function desktopStorage() {
  const entries = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: vi.fn((key: string, value: string) => entries.set(key, value)),
    removeItem: (key: string) => entries.delete(key),
  };
  const window = Object.assign(new EventTarget(), { localStorage });
  vi.stubGlobal("window", window);
  return window;
}

function transcript(scrollTop = 300) {
  const message = {
    dataset: { messageId: "question" },
    closest: (): object | null => null,
    getBoundingClientRect: () => ({ top: 132 }),
  };
  const state = {
    scrollTop,
    scrollHeight: 1200,
    clientHeight: 400,
    getBoundingClientRect: () => ({ left: 0, top: 40, width: 600, height: 400 }),
    closest: () => null,
    contains: () => true,
    querySelector: vi.fn(() => message as typeof message | null),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  vi.stubGlobal("document", {
    elementsFromPoint: () => [{ closest: () => message }],
  });
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  return { message, state, viewport: state as unknown as HTMLElement };
}

it("restores the same visible message offset after selecting another conversation", () => {
  const { viewport } = transcript();
  rememberConversationReadingPosition("first", viewport, false);
  const saved = conversationReadingPosition("first")!;

  const next = transcript(500);
  next.message.getBoundingClientRect = () => ({ top: 252 });
  restoreConversationReadingPosition(next.viewport, saved);

  expect(next.state.querySelector).toHaveBeenCalledWith('[data-message-id="question"]');
  expect(next.state.scrollTop).toBe(620);
  expect(conversationReadingPosition("second")).toBeUndefined();
});

it("forgets only the position of the conversation that returns to the latest message", () => {
  const { viewport } = transcript();
  rememberConversationReadingPosition("returning", viewport, false);
  rememberConversationReadingPosition("still-reading", viewport, false);
  rememberConversationReadingPosition("returning", viewport, true);

  expect(conversationReadingPosition("returning")).toBeUndefined();
  expect(conversationReadingPosition("still-reading")?.messageId).toBe("question");
});

it("restores old positions after a long session without evicting unsaved changes", async () => {
  vi.useFakeTimers();
  vi.resetModules();
  const { rememberConversationReadingPosition, conversationReadingPosition } =
    await import("../ui/features/chat/conversation-reading-position");
  const window = desktopStorage();
  const { viewport, message } = transcript();
  rememberConversationReadingPosition("old", viewport, false);
  vi.runAllTimers();
  window.localStorage.setItem.mockImplementationOnce(() => { throw Error("full"); });
  message.getBoundingClientRect = () => ({ top: 211 });
  rememberConversationReadingPosition("unsaved", viewport, false);
  vi.runAllTimers();
  for (let i = 0; i < 500; i++) conversationReadingPosition("position-" + i);
  expect(conversationReadingPosition("unsaved")?.offset).toBe(171);
  expect(conversationReadingPosition("old")?.offset).toBe(92);
});

it("coalesces scrolling writes and restores the last offset in a new renderer", async () => {
  vi.useFakeTimers();
  const window = desktopStorage();
  const { viewport, message } = transcript();
  const scope = JSON.stringify(["first account", "same session"]);
  rememberConversationReadingPosition(scope, viewport, false);
  message.getBoundingClientRect = () => ({ top: 208 });
  rememberConversationReadingPosition(scope, viewport, false);
  expect(window.localStorage.setItem).not.toHaveBeenCalled();
  vi.runAllTimers();
  expect(window.localStorage.setItem).toHaveBeenCalledOnce();

  vi.resetModules();
  const reopened = await import("../ui/features/chat/conversation-reading-position");
  expect(reopened.conversationReadingPosition(scope)).toEqual({ messageId: "question", offset: 168 });
  expect(reopened.conversationReadingPosition(JSON.stringify(["other account", "same session"]))).toBeUndefined();
});

it("flushes the latest-position removal when the window closes before the timer", async () => {
  vi.useFakeTimers();
  const window = desktopStorage();
  const { viewport } = transcript();
  const scope = "return to latest before closing";
  rememberConversationReadingPosition(scope, viewport, false);
  window.dispatchEvent(new Event("pagehide"));
  expect(window.localStorage.setItem).toHaveBeenCalledOnce();

  rememberConversationReadingPosition(scope, viewport, true);
  window.dispatchEvent(new Event("pagehide"));
  vi.resetModules();
  const reopened = await import("../ui/features/chat/conversation-reading-position");
  expect(reopened.conversationReadingPosition(scope)).toBeUndefined();
});

it("ignores invalid stored positions and keeps in-memory navigation when saving fails", () => {
  vi.useFakeTimers();
  const window = desktopStorage();
  const { viewport } = transcript();
  const scope = "storage unavailable";
  window.localStorage.setItem(`yomni.conversation-reading-position:${scope}`, '{"messageId":"question","offset":"bad"}');
  expect(conversationReadingPosition(scope)).toBeUndefined();
  window.localStorage.setItem.mockImplementationOnce(() => { throw new Error("storage unavailable"); });
  rememberConversationReadingPosition(scope, viewport, false);
  window.dispatchEvent(new Event("pagehide"));
  expect(conversationReadingPosition(scope)).toEqual({ messageId: "question", offset: 92 });
});

it("cancels a pending restore when the reader interacts before the target mounts", () => {
  const { state, viewport } = transcript();
  const disconnect = vi.fn();
  vi.stubGlobal("MutationObserver", class {
    observe = vi.fn();
    disconnect = disconnect;
  });
  state.querySelector.mockReturnValue(null);
  restoreConversationReadingPosition(viewport, { messageId: "question", offset: 92 });
  const wheel = state.addEventListener.mock.calls.find(([name]) => name === "wheel");
  wheel?.[1]();

  expect(disconnect).toHaveBeenCalledOnce();
  expect(state.scrollTop).toBe(300);
});

it("corrects cold transcript resizing only until the reader takes over", () => {
  vi.useFakeTimers();
  const { state, viewport, message } = transcript();
  let growth = 0;
  let resize: (() => void) | undefined;
  const disconnect = vi.fn();
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { resize = callback; }
    observe = vi.fn();
    disconnect = disconnect;
  });
  message.closest = () => ({});
  message.getBoundingClientRect = () => ({ top: 132 + growth - (state.scrollTop - 300) });
  restoreConversationReadingPosition(viewport, { messageId: "question", offset: 92 });
  growth = 64;
  resize?.();
  expect(state.scrollTop).toBe(364);

  const wheel = state.addEventListener.mock.calls.find(([name]) => name === "wheel");
  wheel?.[1]();
  state.scrollTop = 412;
  vi.runAllTimers();
  expect(disconnect).toHaveBeenCalledOnce();
  expect(state.scrollTop).toBe(412);
});

it("waits for a mounted source message to finish rendering before completing its visit", () => {
  const { message, viewport } = transcript();
  const disconnect = vi.fn();
  const observe = vi.fn();
  let updated: (() => void) | undefined;
  vi.stubGlobal("MutationObserver", class {
    constructor(listener: () => void) {
      updated = listener;
    }
    observe = observe;
    disconnect = disconnect;
  });
  const visit = vi.fn().mockReturnValueOnce(false);

  visitTranscriptTarget(viewport, "[data-source-target]", visit);
  expect(visit).toHaveBeenCalledWith(message);
  expect(observe).toHaveBeenCalledWith(
    viewport,
    expect.objectContaining({ attributeFilter: expect.arrayContaining(["aria-busy"]) }),
  );
  expect(disconnect).not.toHaveBeenCalled();

  updated?.();
  expect(visit).toHaveBeenCalledTimes(2);
  expect(disconnect).toHaveBeenCalledOnce();
});

it("distinguishes queued auto-scroll events from reading during a multi-frame resize", () => {
  let top = 1713;
  const view = {
    clientHeight: 603, scrollHeight: 2338,
    get scrollTop() { return top; },
    set scrollTop(next) { top = Math.min(next, this.scrollHeight - 602.5); },
  };
  const element = view as HTMLElement;
  alignConversationEnd(element);
  expect(view.scrollTop).toBe(1735.5);
  view.scrollTop = 1734.66;
  view.scrollHeight = 2532;
  expect(isConversationEndScroll(element)).toBe(true);
  alignConversationEnd(element);
  expect(view.scrollTop).toBe(1929.5);
  view.scrollTop -= 120;
  expect(isConversationEndScroll(element)).toBe(false);
  view.scrollTop = 1929;
  expect(isConversationEndScroll(element)).toBe(false);
});
