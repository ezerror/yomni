import { visitTranscriptTarget } from "./conversation-reading-position";

const highlightName = "yomni-history-search-match";

export function revealConversationSource(
  viewport: HTMLElement,
  { messageId, matchText }: { messageId: string; matchText?: string | undefined },
) {
  let highlight: Highlight | undefined;
  const stop = visitTranscriptTarget(
    viewport,
    `[data-source-target][data-message-id="${CSS.escape(messageId)}"]`,
    (message) => {
      if (
        matchText &&
        message.querySelector('.markdown-document[aria-busy="true"]')
      )
        return false;

      const body = message.querySelector(".message-content, pre");
      const range =
        body && matchText ? findRenderedText(body, matchText) : undefined;
      const match = range?.getBoundingClientRect();
      const rect = match?.height ? match : message.getBoundingClientRect();
      const offset = Math.max(16, (viewport.clientHeight - rect.height) / 2);
      viewport.scrollTop +=
        rect.top - viewport.getBoundingClientRect().top - offset;
      if (range && match?.height && typeof Highlight === "function") {
        highlight = new Highlight(range);
        CSS.highlights?.set(highlightName, highlight);
      }
      message.focus({ preventScroll: true });
    },
  );
  return () => {
    stop?.();
    if (highlight && CSS.highlights?.get(highlightName) === highlight)
      CSS.highlights.delete(highlightName);
  };
}

function findRenderedText(body: Element, query: string): Range | undefined {
  const doc = body.ownerDocument;
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node.parentElement?.closest('button, [hidden], [aria-hidden="true"]')
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  });
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode())
    nodes.push(node as Text);

  const literal = query
    .trim()
    .split(/\s+/u)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("\\s+");
  if (!literal) return;
  const match = new RegExp(literal, "iu").exec(
    nodes.map((node) => node.data).join(""),
  );
  if (!match) return;

  const range = doc.createRange();
  const end = match.index + match[0].length;
  let offset = 0;
  for (const node of nodes) {
    const next = offset + node.length;
    if (offset <= match.index && match.index < next)
      range.setStart(node, match.index - offset);
    if (offset < end && end <= next) {
      range.setEnd(node, end - offset);
      return range;
    }
    offset = next;
  }
}
