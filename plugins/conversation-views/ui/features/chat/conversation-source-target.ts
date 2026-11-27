import { visitTranscriptTarget } from "./conversation-reading-position";
import { transcriptTextBlocks, transcriptTextPattern } from "./conversation-find-text";
import type { ConversationFindMatch } from "./conversation-find-documents";

const highlightName = "yomni-history-search-match";
const blockSelector = [...transcriptTextBlocks].join(",");
const consoleSections = {
  command: ".yomni-agent-console-command, .yomni-terminal-failure-console .yomni-terminal-control-command",
  output: ".yomni-agent-console > pre:not(.yomni-agent-console-command), .yomni-terminal-failure-console .yomni-terminal-control-output",
  directory: ".yomni-agent-console > div:first-child",
};

export function revealConversationSource(
  viewport: HTMLElement,
  { messageId, matchText, occurrence = 0, focus = true, part, toolCallId }: {
    messageId: string;
    matchText?: string | undefined;
    occurrence?: number;
    focus?: boolean;
  } & Pick<ConversationFindMatch, "part" | "toolCallId">,
) {
  let highlight: Highlight | undefined;
  let frame: number | undefined;
  const message = `[data-message-id="${CSS.escape(messageId)}"]`;
  const selector = toolCallId
    ? `[data-tool-call-id="${CSS.escape(toolCallId)}"]`
    : focus
      ? `${message}[data-source-target]`
      : `${message}[data-message-role]:has(.message-content)`;
  const stop = visitTranscriptTarget(
    viewport,
    selector,
    (message) => {
      const body = part && part !== "progress"
        ? message.querySelector(consoleSections[part])
        : message.querySelector(".message-content") ?? message.querySelector(":scope > pre");
      if (part && (!body || body.closest('[hidden], [aria-hidden="true"]'))) return false;
      if (matchText && body?.querySelector('.markdown-document[aria-busy="true"]')) return false;
      const range =
        body && matchText ? findRenderedText(body, matchText, occurrence) : undefined;
      const reveal = () => {
        if (!message.isConnected || body?.closest('[hidden], [aria-hidden="true"]')) return;
        if (range) scrollInsideMessage(range, viewport);
        const match = range?.getBoundingClientRect();
        const rect = match?.height ? match : message.getBoundingClientRect();
        const offset = Math.max(16, (viewport.clientHeight - rect.height) / 2);
        viewport.scrollTop += rect.top - viewport.getBoundingClientRect().top - offset;
        if (range && match?.height && typeof Highlight === "function") {
          highlight = new Highlight(range);
          CSS.highlights?.set(highlightName, highlight);
        }
        if (focus) message.focus({ preventScroll: true });
      };
      if (part && body) {
        // The tool DOM mounts as the three existing disclosures begin opening.
        // Wait for their clip boxes before calculating the final scroll position.
        const deadline = performance.now() + 2_000;
        const settle = () => {
          if (!body.isConnected || body.closest('[hidden], [aria-hidden="true"]')) return;
          if (performance.now() < deadline && openingDisclosure(body, viewport))
            frame = requestAnimationFrame(settle);
          else reveal();
        };
        frame = requestAnimationFrame(settle);
      } else reveal();
    },
  );
  return () => {
    stop?.();
    if (frame !== undefined) cancelAnimationFrame(frame);
    if (highlight && CSS.highlights?.get(highlightName) === highlight)
      CSS.highlights.delete(highlightName);
  };
}

function openingDisclosure(body: Element, viewport: HTMLElement): boolean {
  for (let node = body.parentElement; node && node !== viewport; node = node.parentElement) {
    if (
      node.style.overflow === "hidden" &&
      node.getAttribute("aria-hidden") === "false" &&
      node.clientHeight + 2 < node.scrollHeight
    )
      return true;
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
