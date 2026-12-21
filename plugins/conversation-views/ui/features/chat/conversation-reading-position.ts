interface ReadingPosition {
  readonly messageId: string;
  readonly offset: number;
}

const storagePrefix = "yomni.conversation-reading-position:";
const positions = new Map<string, ReadingPosition | undefined>();
const pending = new Set<string>();
const recentPositionLimit = 128;
const restoring = new WeakSet<HTMLElement>();
// A scroll event is delivered on a later frame. During a dock resize its
// original destination may no longer be the end of the transcript.
const latestTargets = new WeakMap<HTMLElement, number>();

export function alignConversationEnd(viewport: HTMLElement) {
  // scrollHeight and clientHeight round separately. At fractional display
  // scales their difference can move the last line by a device pixel when
  // earlier virtual turns resize. Let the browser clamp to its actual limit.
  viewport.scrollTop = viewport.scrollHeight;
  latestTargets.set(viewport, viewport.scrollTop);
}

export function isConversationEndScroll(viewport: HTMLElement) {
  const target = latestTargets.get(viewport);
  if (target === undefined) return false;
  if (Math.abs(viewport.scrollTop - target) <= 1) return true;
  latestTargets.delete(viewport);
  return false;
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
const messageSelector =
  '[data-message-role="user"][data-message-id], [data-message-role="assistant"][data-message-id]';

function rememberPosition(scope: string, position: ReadingPosition | undefined) {
  positions.delete(scope);
  positions.set(scope, position);
  trimPositions();
}

function trimPositions() {
  // Only discard recoverable positions. Unsaved scrolls survive storage errors.
  if (positions.size <= recentPositionLimit + pending.size) return;
  for (const scope of positions.keys()) {
    if (!pending.has(scope)) positions.delete(scope);
    if (positions.size <= recentPositionLimit + pending.size) break;
  }
}

export function conversationReadingPosition(scope: string | undefined) {
  if (!scope) return undefined;
  if (typeof window !== "undefined" && !pending.has(scope)) {
    try {
      const saved: Partial<ReadingPosition> | null = JSON.parse(
        window.localStorage.getItem(storagePrefix + scope) ?? "null",
      );
      rememberPosition(
        scope,
        saved && typeof saved.messageId === "string" && saved.messageId &&
          typeof saved.offset === "number" && Number.isFinite(saved.offset)
          ? { messageId: saved.messageId, offset: saved.offset }
          : undefined,
      );
    } catch {
      // A storage failure must not break navigation or the window's current position.
    }
  }
  return positions.get(scope);
}

function flushReadingPositions() {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  window.removeEventListener("pagehide", flushReadingPositions);
  window.removeEventListener("visibilitychange", flushWhenHidden);
  for (const scope of pending) {
    try {
      const key = storagePrefix + scope;
      const position = positions.get(scope);
      if (position) window.localStorage.setItem(key, JSON.stringify(position));
      else window.localStorage.removeItem(key);
      pending.delete(scope);
    } catch {
      // Keep the in-memory position available if storage is unavailable.
    }
  }
  trimPositions();
}

function flushWhenHidden() {
  if (document.visibilityState === "hidden") flushReadingPositions();
}

function setReadingPosition(
  scope: string,
  position: ReadingPosition | undefined,
) {
  const previous = positions.get(scope);
  if (
    previous?.messageId === position?.messageId &&
    previous?.offset === position?.offset
  )
    return;
  if (typeof window !== "undefined") pending.add(scope);
  rememberPosition(scope, position);
  if (typeof window === "undefined") return;
  if (saveTimer !== undefined) return;
  // Keep writes off the scroll path and flush the last position when closing.
  saveTimer = setTimeout(flushReadingPositions, 200);
  window.addEventListener("pagehide", flushReadingPositions);
  window.addEventListener("visibilitychange", flushWhenHidden);
}

export function rememberConversationReadingPosition(
  scope: string,
  viewport: HTMLElement,
  followingLatest: boolean,
) {
  if (restoring.has(viewport)) return;
  if (followingLatest) {
    setReadingPosition(scope, undefined);
    return;
  }
  const { left, top, width, height } = viewport.getBoundingClientRect();
  const x = left + width / 2;
  for (const offset of [Math.min(24, height / 4), height / 2]) {
    for (const node of document.elementsFromPoint(x, top + offset)) {
      const message = node.closest<HTMLElement>(messageSelector);
      if (!message?.dataset.messageId || !viewport.contains(message)) continue;
      if (message.closest(".yomni-agent-activity, .process-group")) continue;
      setReadingPosition(scope, {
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
): () => void {
  const scroller = viewport.closest(".yomni-message-scroller") ?? viewport;
  let stopWaiting: (() => void) | undefined;
  let resize: ResizeObserver | undefined;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  function stop() {
    restoring.delete(viewport);
    stopWaiting?.();
    resize?.disconnect();
    clearTimeout(settleTimer);
    scroller.removeEventListener("pointerdown", stop, true);
    scroller.removeEventListener("wheel", stop, true);
    scroller.removeEventListener("keydown", stop, true);
  }
  restoring.add(viewport);
  scroller.addEventListener("pointerdown", stop, true);
  scroller.addEventListener("wheel", stop, true);
  scroller.addEventListener("keydown", stop, true);
  stopWaiting = visitTranscriptTarget(
    viewport,
    `[data-message-id="${CSS.escape(position.messageId)}"]`,
    (message) => {
      const adjust = () => {
        if (!viewport.contains(message)) return;
        const delta = message.getBoundingClientRect().top -
          viewport.getBoundingClientRect().top - position.offset;
        if (Math.abs(delta) > 0.5) viewport.scrollTop += delta;
      };
      adjust();
      const transcript = message.closest(".standard-conversation");
      if (!transcript || typeof ResizeObserver === "undefined") {
        stop();
        return;
      }
      // Cold virtual turns can resize after the target first becomes available.
      resize = new ResizeObserver(adjust);
      resize.observe(transcript);
      settleTimer = setTimeout(() => {
        if (!restoring.has(viewport)) return;
        adjust();
        stop();
      }, 700);
    },
  );
  return stop;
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
    attributeFilter: ["aria-busy", "aria-hidden", "data-source-target", "data-diff-page"],
  });
  return stop;
}
