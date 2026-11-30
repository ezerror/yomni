import type { Root, RootContent } from "hast";
import type { FileSelection } from "./selection-draft";

const sourceRange = "data-file-source-range";
const sourceSelector = `[${sourceRange}]`;

function renderedText(node: RootContent): string {
  if (node.type === "text") return node.value;
  return node.type === "element"
    ? node.children.map(renderedText).join("")
    : "";
}

/** The same Markdown parse that renders the preview provides its source coordinates. */
export function markMarkdownSource(source: string) {
  return (tree: Root) => {
    function visit(node: RootContent, parent?: string): RootContent {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (node.type === "element") {
        if (
          parent === "pre" &&
          node.tagName === "code" &&
          start != null &&
          end != null
        ) {
          const preview = renderedText(node);
          const original = source.slice(start, end);
          const firstNewline = original.indexOf("\n");
          const body =
            /^\s*(?:`{3,}|~{3,})/.test(original) && firstNewline >= 0
              ? firstNewline + 1
              : 0;
          node.properties[sourceRange] = original.startsWith(preview, body)
            ? `${start + body}:${start + body + preview.length}`
            : `${start}:${end}`;
        } else {
          node.children = node.children.map((child) =>
            visit(child, node.tagName),
          ) as typeof node.children;
        }
        return node;
      }
      if (
        node.type !== "text" ||
        !node.value.trim() ||
        start == null ||
        end == null
      )
        return node;
      return {
        type: "element",
        tagName: "span",
        properties: { [sourceRange]: `${start}:${end}` },
        children: [node],
      };
    }
    tree.children = tree.children.map((node) => visit(node));
  };
}

export function markdownPreviewRange(
  container: HTMLElement,
  selection: Selection,
) {
  if (selection.rangeCount !== 1) return;
  const shadowRoots: ShadowRoot[] = [];
  for (
    let root = container.getRootNode();
    root instanceof ShadowRoot;
    root = root.host.getRootNode()
  )
    shadowRoots.push(root);
  const selected =
    selection.getComposedRanges?.({ shadowRoots })[0] ??
    selection.getRangeAt(0);
  // Chromium retargets the document selection to the panel host, where it can
  // appear collapsed even when the selection in the panel contains text.
  if (
    selected.collapsed ||
    !container.contains(selected.startContainer) ||
    !container.contains(selected.endContainer)
  )
    return;
  const range = container.ownerDocument.createRange();
  range.setStart(selected.startContainer, selected.startOffset);
  range.setEnd(selected.endContainer, selected.endOffset);
  return range;
}

export function markdownSourceSelection(
  source: string,
  range: Range,
): FileSelection | undefined {
  const ancestor = range.commonAncestorContainer;
  const parent =
    ancestor instanceof Element ? ancestor : ancestor.parentElement;
  if (!parent) return;
  const owner = parent.closest(sourceSelector);
  const markers = owner
    ? [owner]
    : Array.from(parent.querySelectorAll(sourceSelector));
  let first: number | undefined;
  let last: number | undefined;
  for (const marker of markers) {
    if (!range.intersectsNode(marker)) continue;
    const [start, end] = marker
      .getAttribute(sourceRange)!
      .split(":")
      .map(Number);
    const selected = marker.ownerDocument.createRange();
    selected.selectNodeContents(marker);
    if (range.compareBoundaryPoints(Range.START_TO_START, selected) > 0)
      selected.setStart(range.startContainer, range.startOffset);
    if (range.compareBoundaryPoints(Range.END_TO_END, selected) < 0)
      selected.setEnd(range.endContainer, range.endOffset);
    const fragment = selected.toString();
    if (!fragment) continue;

    if (marker.textContent === source.slice(start, end)) {
      selected.setStart(marker, 0);
      const untilEnd = selected.toString().length;
      first ??= start + untilEnd - fragment.length;
      last = start + untilEnd;
    } else {
      // Entities and indented or normalized code may render at different lengths.
      first ??= start;
      last = end;
    }
  }
  if (first == null || last == null || first >= last) return;
  const text = source.slice(first, last);
  if (!text.trim()) return;
  const position = (offset: number) => {
    let line = 0;
    let lineStart = 0;
    for (
      let i = source.indexOf("\n");
      i !== -1 && i < offset;
      i = source.indexOf("\n", i + 1)
    ) {
      line++;
      lineStart = i + 1;
    }
    return { line, character: offset - lineStart };
  };
  return { start: position(first), end: position(last), text };
}
