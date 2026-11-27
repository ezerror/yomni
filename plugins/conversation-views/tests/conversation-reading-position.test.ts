import { afterEach, expect, it, vi } from "vitest";
import {
  conversationReadingPosition,
  rememberConversationReadingPosition,
  restoreConversationReadingPosition,
  visitTranscriptTarget,
} from "../ui/features/chat/conversation-reading-position";

afterEach(() => vi.unstubAllGlobals());

function transcript(scrollTop = 300) {
  const message = {
    dataset: { messageId: "question" },
    closest: () => null,
    getBoundingClientRect: () => ({ top: 132 }),
  };
  const state = {
    scrollTop,
    scrollHeight: 1200,
    clientHeight: 400,
    getBoundingClientRect: () => ({ left: 0, top: 40, width: 600, height: 400 }),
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
