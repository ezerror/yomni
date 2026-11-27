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
  function restore() {
    const message = viewport.querySelector<HTMLElement>(
      `[data-message-id="${CSS.escape(position.messageId)}"]`,
    );
    if (!message) return false;
    viewport.scrollTop +=
      message.getBoundingClientRect().top -
      viewport.getBoundingClientRect().top -
      position.offset;
    return true;
  }
  if (restore()) return;

  // The recorded turn can be waiting for the transcript's lazy renderer.
  const observer = new MutationObserver(() => {
    if (restore()) stop();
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
  observer.observe(viewport, { childList: true, subtree: true });
  return stop;
}
