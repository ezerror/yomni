import { visitTranscriptTarget } from "./conversation-reading-position";
import { transcriptTextBlocks, transcriptTextPattern } from "./conversation-find-text";
import type { ConversationFindMatch } from "./conversation-find-documents";

const highlightName = "yomni-history-search-match";
const disclosureTimeoutMs = 2_000;
const blockSelector = [...transcriptTextBlocks].join(",");
const consoleSections = {
  command: ".yomni-agent-console-command, .yomni-terminal-failure-console .yomni-terminal-control-command",
  output: '.yomni-agent-console [data-console-text="output"] > pre, .yomni-agent-console > pre:not(.yomni-agent-console-command), .yomni-terminal-failure-console .yomni-terminal-control-output',
  directory: ".yomni-agent-console > div:first-child",
};

type FindBox = Pick<DOMRectReadOnly, "top" | "bottom" | "left" | "right">;
const findViewMargin = 12;

/** Keep the match and its controls visible together when they fit. */
export function transcriptFindScrollDelta(
  match: FindBox,
  view: Pick<FindBox, "top" | "bottom">,
  bar?: FindBox,
  controls?: FindBox,
): number {
  const unobstructedTop = (box: FindBox) => bar && box.left < bar.right && box.right > bar.left
    ? Math.max(view.top, bar.bottom)
    : view.top;
  const top = unobstructedTop(match);
  const bottom = view.bottom;
  const center = (match.top + match.bottom - top - bottom) / 2;
  if (!controls || controls.top >= match.top) return center;

  const controlsTop = unobstructedTop(controls);
  const latest = match.bottom - (bottom - findViewMargin);
  const earliest = controls.top - (controlsTop + findViewMargin);
  return latest <= earliest ? Math.min(center, earliest) : center;
}

export function revealConversationSource(
  viewport: HTMLElement,
  { messageId, matchText, occurrence = 0, focus = true, part, toolCallId, fileIndex, diffPage, diffCell }: {
    messageId: string;
    matchText?: string | undefined;
    occurrence?: number;
    focus?: boolean;
  } & Pick<ConversationFindMatch, "part" | "toolCallId" | "fileIndex" | "diffPage" | "diffCell">,
) {
  let highlight: Highlight | undefined;
  let frame: number | undefined;
  let diffLayout: MutationObserver | undefined;
  let outputLayout: MutationObserver | undefined;
  let stopAligning: (() => void) | undefined;
  const findBar = viewport.closest(".workspace")?.querySelector(":scope > .conversation-find-bar");
  const message = `[data-message-id="${CSS.escape(messageId)}"]`;
  const surface = part === "reasoning" ? ".yomni-agent-reasoning" : ".message-content";
  const reasoningPart = `[data-reasoning-message="${CSS.escape(messageId)}"]`;
  const selector = toolCallId
    ? `[data-tool-call-id="${CSS.escape(toolCallId)}"]`
    : focus
      ? `${message}[data-source-target]`
      : part === "reasoning"
        ? `${reasoningPart}, ${message}[data-message-role]:has(${surface})`
        : `${message}[data-message-role]:has(${surface})`;
  const stop = visitTranscriptTarget(
    viewport,
    selector,
    (message) => {
      const getBody = () => {
        if (part === "reasoning") return message.matches(reasoningPart) ? message :
          message.querySelector(reasoningPart) ?? message.querySelector(".yomni-agent-reasoning-content");
        if (part === "file-path" || part === "file-line") {
          const file = message.querySelector(`[data-file-change-index="${fileIndex}"]`);
          const scope = diffPage === undefined ? file : file?.querySelector(`[data-diff-page="${diffPage}"]`);
          return scope?.querySelector(diffCell
            ? `[data-diff-cell="${CSS.escape(diffCell)}"]`
            : ".yomni-filesystem-change-path > span") ?? null;
        }
        if (part && part !== "progress") return message.querySelector(consoleSections[part]);
        return message.querySelector(".message-content") ?? message.querySelector(":scope > pre");
      };
      const body = getBody();
      if (part && (!body || body.closest('[hidden], [aria-hidden="true"]'))) return false;
      if (matchText && body?.querySelector('.markdown-document[aria-busy="true"]')) return false;
      const rangeFor = (body: Element | null) =>
        body && matchText ? findRenderedText(body, matchText, occurrence) : undefined;
      const paint = (range: Range) => {
        if (typeof Highlight !== "function") return;
        highlight = new Highlight(range);
        CSS.highlights?.set(highlightName, highlight);
      };
      const reveal = (current: Element | null, preparedRange?: Range) => {
        if (!message.isConnected || current?.closest('[hidden], [aria-hidden="true"]')) return;
        let range = preparedRange ?? rangeFor(current);
        const diff = part === "file-line" && current?.closest("[data-diff-mode]");
        const align = () => {
          if (!viewport.contains(message) || current?.closest('[hidden], [aria-hidden="true"]')) return;
          if (range && !viewport.contains(range.startContainer)) return;
          if (range) scrollInsideMessage(range, viewport);
          const match = range?.getBoundingClientRect();
          const rect = match?.height ? match : message.getBoundingClientRect();
          const top = viewport.getBoundingClientRect().top;
          const bottom = top + viewport.clientHeight;
          const controls = diff ? diff.querySelector(".yomni-agent-diff-pages")?.getBoundingClientRect() : undefined;
          const delta = match?.height
            ? transcriptFindScrollDelta(match, { top, bottom }, findBar?.getBoundingClientRect(), controls)
            : rect.top - top - Math.max(16, (viewport.clientHeight - rect.height) / 2);
          if (Math.abs(delta) > 0.5) viewport.scrollTop += delta;
        };
        align();
        if (range?.getBoundingClientRect().height) paint(range);
        if (diff && highlight) {
          // Resizing and paging can replace or reuse the selected cell.
          diffLayout = new MutationObserver(() => {
            if (CSS.highlights?.get(highlightName) !== highlight) return;
            range = rangeFor(getBody());
            if (range) paint(range);
            else if (highlight) {
              CSS.highlights?.delete(highlightName);
              highlight = undefined;
            }
          });
          diffLayout.observe(diff, { attributeFilter: ["data-diff-mode", "data-diff-page"] });
        }
        if (focus) {
          const anchor = toolCallId
            ? message.querySelector<HTMLElement>(".yomni-tool-execution-summary") ?? message
            : message;
          anchor.focus({ preventScroll: true });
        }
        if (focus || diff) {
          stopAligning?.();
          stopAligning = alignUntilTranscriptSettles(viewport, message, align);
        }
      };
      if (part && body) {
        // Opening the tool mounts the text before the disclosure finishes.
        // Reveal as soon as its exact lines fit inside the animated clips.
        let deadline = performance.now() + disclosureTimeoutMs;
        let targetBody: Element | undefined;
        let targetRange: Range | undefined;
        let pendingOutput: HTMLButtonElement | undefined;
        let textChanged = false;
        const settle = () => {
          frame = undefined;
          const current = getBody();
          if (!current?.isConnected || current.closest('[hidden], [aria-hidden="true"]')) return;
          if (current !== targetBody) deadline = performance.now() + disclosureTimeoutMs;
          if (
            current !== targetBody ||
            textChanged ||
            (pendingOutput && !pendingOutput.isConnected) ||
            (targetRange &&
              (targetRange.collapsed ||
                !current.contains(targetRange.startContainer) ||
                !current.contains(targetRange.endContainer)))
          ) {
            targetBody = current;
            textChanged = false;
            pendingOutput = undefined;
            targetRange = rangeFor(current);
            if (targetRange) scrollInsideMessage(targetRange, viewport);
            else if (part === "output" && matchText) {
              pendingOutput = current
                .closest(".yomni-agent-console")
                ?.querySelector<HTMLButtonElement>("[data-console-expand-output]") ?? undefined;
              if (pendingOutput) {
                // The full text may include occurrences beyond the current preview.
                pendingOutput.click();
                return;
              }
            }
          }
          const rect = targetRange?.getBoundingClientRect();
          if (
            performance.now() < deadline &&
            openingDisclosure(current, viewport, rect?.height ? rect : undefined)
          )
            frame = requestAnimationFrame(settle);
          else reveal(current, targetRange);
        };
        if (part === "output" && matchText) {
          outputLayout = new MutationObserver((records) => {
            const current = getBody();
            textChanged ||= records.some((record) =>
              record.type !== "attributes" && current?.contains(record.target),
            );
            if (frame !== undefined) return;
            if (current !== targetBody || (pendingOutput && !pendingOutput.isConnected)) {
              // A plugin renderer may replace the generic output after it loads.
              settle();
              return;
            }
            if (!textChanged) return;
            if (!highlight) {
              settle();
              return;
            }
            if (CSS.highlights?.get(highlightName) !== highlight) return;
            // Updating a running log can collapse the old Range. Repaint without moving the reader.
            textChanged = false;
            targetRange = rangeFor(current);
            if (targetRange) paint(targetRange);
            else {
              CSS.highlights?.delete(highlightName);
              highlight = undefined;
            }
          });
          outputLayout.observe(message, {
            characterData: true,
            childList: true,
            subtree: true,
            attributeFilter: ["aria-hidden", "hidden"],
          });
        }
        settle();
      } else reveal(body);
    },
  );
  return () => {
    stop?.();
    if (frame !== undefined) cancelAnimationFrame(frame);
    diffLayout?.disconnect();
    outputLayout?.disconnect();
    stopAligning?.();
    if (highlight && CSS.highlights?.get(highlightName) === highlight)
      CSS.highlights.delete(highlightName);
  };
}


/** Earlier virtual turns can still change height after a search target is rendered. */
function alignUntilTranscriptSettles(
  viewport: HTMLElement,
  message: HTMLElement,
  align: () => void,
): (() => void) | undefined {
  const transcript = message.closest(".standard-conversation");
  if (!transcript || typeof ResizeObserver === "undefined") return;
  const scroller = viewport.closest(".yomni-message-scroller") ?? viewport;
  const input = new AbortController();
  let frame: number | undefined;
  const observer = new ResizeObserver(() => {
    frame ??= requestAnimationFrame(() => {
      frame = undefined;
      align();
    });
  });
  const timer = window.setTimeout(() => {
    align();
    stop();
  }, disclosureTimeoutMs);
  function stop() {
    if (frame !== undefined) cancelAnimationFrame(frame);
    observer.disconnect();
    window.clearTimeout(timer);
    input.abort();
  }
  for (const event of ["pointerdown", "wheel", "keydown"])
    scroller.addEventListener(event, stop, { signal: input.signal, capture: true });
  observer.observe(transcript);
  return stop;
}

/** Focus the already requested tool once its group and details are open. */
export function revealConversationTool(viewport: HTMLElement, toolCallId: string) {
  let frame: number | undefined;
  const input = new AbortController();
  const cancelFrame = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    input.abort();
  };
  for (const event of ["pointerdown", "wheel", "keydown"])
    viewport.addEventListener(event, cancelFrame, { signal: input.signal });
  const stop = visitTranscriptTarget(
    viewport,
    `[data-tool-call-id="${CSS.escape(toolCallId)}"]`,
    (row) => {
      if (row.dataset.rendered === "false" || row.closest('[aria-hidden="true"]'))
        return false;
      const header = row.querySelector<HTMLButtonElement>(".yomni-tool-execution-summary");
      if (header?.getAttribute("aria-expanded") === "false") return false;
      const detail = row.querySelector(".yomni-tool-execution-detail");
      if (detail?.closest('[aria-hidden="true"]')) return false;
      const target = header ?? row;
      const deadline = performance.now() + disclosureTimeoutMs;
      const settle = () => {
        if (!target.isConnected || target.closest('[aria-hidden="true"]')) {
          input.abort();
          return;
        }
        if (performance.now() < deadline &&
            openingDisclosure(target, viewport, target.getBoundingClientRect())) {
          frame = requestAnimationFrame(settle);
          return;
        }
        input.abort();
        if (!header) row.tabIndex = -1;
        target.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
        target.focus({ preventScroll: true });
      };
      settle();
    },
  );
  return () => {
    stop?.();
    cancelFrame();
  };
}

function openingDisclosure(body: Element, viewport: HTMLElement, match?: DOMRect): boolean {
  for (let node = body.parentElement; node && node !== viewport; node = node.parentElement) {
    if (
      node.style.overflow === "hidden" &&
      node.getAttribute("aria-hidden") === "false" &&
      node.clientHeight + 2 < node.scrollHeight
    ) {
      if (!match) return true;
      const top = node.getBoundingClientRect().top + node.clientTop;
      if (match.top < top - 1 || match.bottom > top + node.clientHeight + 1)
        return true;
    }
  }
  return false;
}

function scrollInsideMessage(range: Range, viewport: HTMLElement) {
  for (let node = range.startContainer.parentElement; node && node !== viewport; node = node.parentElement) {
    if (node.scrollHeight <= node.clientHeight && node.scrollWidth <= node.clientWidth) continue;
    const style = getComputedStyle(node);
    if (!/auto|scroll/.test(`${style.overflowX} ${style.overflowY}`)) continue;
    const bounds = node.getBoundingClientRect();
    const rect = range.getBoundingClientRect();
    if (/auto|scroll/.test(style.overflowY) && (rect.top < bounds.top || rect.bottom > bounds.bottom))
      node.scrollTop += (rect.top + rect.bottom - bounds.top - bounds.bottom) / 2;
    if (/auto|scroll/.test(style.overflowX) && (rect.left < bounds.left || rect.right > bounds.right))
      node.scrollLeft += (rect.left + rect.right - bounds.left - bounds.right) / 2;
  }
}

function findRenderedText(body: Element, query: string, occurrence: number): Range | undefined {
  const pattern = transcriptTextPattern(query, "giu");
  if (!pattern) return;
  const doc = body.ownerDocument;
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node.parentElement?.closest('button, [hidden], [aria-hidden="true"]')
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  });
  const nodes: { node: Text; offset: number }[] = [];
  let text = "";
  let lastBlock: Element | null | undefined;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const block = node.parentElement?.closest(blockSelector);
    if (text && block !== lastBlock) text += " ";
    nodes.push({ node, offset: text.length });
    text += node.data;
    lastBlock = block;
  }
  let match: RegExpMatchArray | undefined;
  for (const candidate of text.matchAll(pattern)) {
    if (occurrence-- === 0) {
      match = candidate;
      break;
    }
  }
  const start = match?.index;
  if (!match || start === undefined) return;

  const range = doc.createRange();
  const end = start + match[0].length;
  for (const { node, offset } of nodes) {
    const next = offset + node.length;
    if (offset <= start && start < next)
      range.setStart(node, start - offset);
    if (offset < end && end <= next) {
      range.setEnd(node, end - offset);
      return range;
    }
  }
}
