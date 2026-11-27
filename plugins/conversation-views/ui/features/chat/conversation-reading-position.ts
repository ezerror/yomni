interface ReadingPosition {
  readonly messageId: string;
  readonly offset: number;
}

const positions = new Map<string, ReadingPosition>();
const messageSelector =
  '[data-message-role="user"][data-message-id], [data-message-role="assistant"][data-message-id]';

export function conversationReadingPosition(scope: string | undefined) {
  return scope ? positions.get(scope) : undefined;
}

export function rememberConversationReadingPosition(
  scope: string,
  viewport: HTMLElement,
  followingLatest: boolean,
) {
  if (followingLatest) {
    positions.delete(scope);
    return;
  }
  const { left, top, width, height } = viewport.getBoundingClientRect();
  const x = left + width / 2;
  for (const offset of [Math.min(24, height / 4), height / 2]) {
    for (const node of document.elementsFromPoint(x, top + offset)) {
      const message = node.closest<HTMLElement>(messageSelector);
      if (!message?.dataset.messageId || !viewport.contains(message)) continue;
      if (message.closest(".yomni-agent-activity, .process-group")) continue;
      positions.set(scope, {
        messageId: message.dataset.messageId,
        offset: message.getBoundingClientRect().top - top,
      });
      return;
    }
  }
}

export function restoreConversationReadingPosition(
  viewport: HTMLElement,
  position: ReadingPosition,
): (() => void) | undefined {
  return visitTranscriptTarget(
    viewport,
    `[data-message-id="${CSS.escape(position.messageId)}"]`,
    (message) => {
      viewport.scrollTop +=
        message.getBoundingClientRect().top -
        viewport.getBoundingClientRect().top -
        position.offset;
    },
  );
}

export function visitTranscriptTarget(
  viewport: HTMLElement,
  selector: string,
  visit: (message: HTMLElement) => boolean | void,
): (() => void) | undefined {
  function visitIfReady() {
    const message = viewport.querySelector<HTMLElement>(selector);
    return !!message && visit(message) !== false;
  }
  if (visitIfReady()) return;

  // The turn or its Markdown can still be waiting for the transcript renderer.
  const observer = new MutationObserver(() => {
    if (visitIfReady()) stop();
  });
  function stop() {
    observer.disconnect();
    viewport.removeEventListener("pointerdown", stop);
    viewport.removeEventListener("wheel", stop);
    viewport.removeEventListener("keydown", stop);
  }
  viewport.addEventListener("pointerdown", stop);
  viewport.addEventListener("wheel", stop);
  viewport.addEventListener("keydown", stop);
  observer.observe(viewport, {
    childList: true,
    subtree: true,
    attributeFilter: ["aria-busy", "aria-hidden", "data-source-target"],
  });
  return stop;
}
