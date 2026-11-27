import { visitTranscriptTarget } from "./conversation-reading-position";
import { transcriptTextBlocks, transcriptTextPattern } from "./conversation-find-text";

const highlightName = "yomni-history-search-match";
const blockSelector = [...transcriptTextBlocks].join(",");

export function revealConversationSource(
  viewport: HTMLElement,
  { messageId, matchText, occurrence = 0, focus = true }: {
    messageId: string;
    matchText?: string | undefined;
    occurrence?: number;
    focus?: boolean;
  },
) {
  let highlight: Highlight | undefined;
  const message = `[data-message-id="${CSS.escape(messageId)}"]`;
  const selector = focus
    ? `${message}[data-source-target]`
    : `${message}[data-message-role]:has(.message-content)`;
  const stop = visitTranscriptTarget(
    viewport,
    selector,
    (message) => {
      if (
        matchText &&
        message.querySelector('.markdown-document[aria-busy="true"]')
      )
        return false;

      const body =
        message.querySelector(".message-content") ?? message.querySelector(":scope > pre");
      const range =
        body && matchText ? findRenderedText(body, matchText, occurrence) : undefined;
      const match = range?.getBoundingClientRect();
      const rect = match?.height ? match : message.getBoundingClientRect();
      const offset = Math.max(16, (viewport.clientHeight - rect.height) / 2);
      viewport.scrollTop +=
        rect.top - viewport.getBoundingClientRect().top - offset;
      if (range && match?.height && typeof Highlight === "function") {
        highlight = new Highlight(range);
        CSS.highlights?.set(highlightName, highlight);
      }
      if (focus) message.focus({ preventScroll: true });
    },
  );
  return () => {
    stop?.();
    if (highlight && CSS.highlights?.get(highlightName) === highlight)
      CSS.highlights.delete(highlightName);
  };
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
