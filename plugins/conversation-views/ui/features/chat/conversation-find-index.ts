import type { Root, RootContent } from "hast";
import { unified } from "unified";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { lineDiff, unifiedLineDiff } from "@yomni/ui/line-diff";
import { messageContentParts } from "../../content/message-content";
import type { ConversationFindMatch, FindDocument, FindFileDocument, FindTextDocument } from "./conversation-find-documents";
import { transcriptTextBlocks, transcriptTextPattern } from "./conversation-find-text";

const markdown = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkMath)
  .use(remarkRehype);

function textContent(node: Root | RootContent): string {
  if (node.type === "text") return node.value;
  if (!("children" in node)) return "";
  const text = node.children.map(textContent).join("");
  return node.type === "element" && transcriptTextBlocks.has(node.tagName)
    ? ` ${text} `
    : text;
}

function markdownText(source: string): string {
  return messageContentParts(source)
    .flatMap((part) =>
      "text" in part
        ? [textContent(markdown.runSync(markdown.parse(part.text)) as Root)]
        : [],
    )
    .join(" ");
}

function fileChangeText({ id, toolCallId, fileIndex, change }: FindFileDocument): FindTextDocument[] {
  const documents: FindTextDocument[] = [];
  const address = { id, toolCallId, fileIndex, markdown: false };
  if (change.path)
    documents.push({
      ...address,
      part: "file-path",
      text: change.movePath ? `${change.path} → ${change.movePath}` : change.path,
    });
  if (!change.patch && (change.before === undefined || change.after === undefined))
    return documents;

  const diff = change.patch === undefined
    ? lineDiff(change.before ?? "", change.after ?? "", change.startLine)
    : unifiedLineDiff(change.patch);
  for (const { left, right } of diff.rows) {
    // Unchanged context appears on both sides in split view. Match it once.
    if (left?.changed && left.text)
      documents.push({ ...address, part: "file-line", diffCell: `left:${left.line}`, text: left.text });
    if (right?.text)
      documents.push({ ...address, part: "file-line", diffCell: `right:${right.line}`, text: right.text });
  }
  return documents;
}

export class ConversationFindIndex {
  private documents = new Map<string, { source: string; text: string; markdown: boolean }>();
  private fileChanges = new WeakMap<FindFileDocument, FindTextDocument[]>();

  private textDocuments(documents: readonly FindDocument[]): FindTextDocument[] {
    return documents.flatMap((document) => {
      if (!("change" in document)) return document;
      const cached = this.fileChanges.get(document);
      if (cached) return cached;
      const text = fileChangeText(document);
      this.fileChanges.set(document, text);
      return text;
    });
  }

  find(documents: readonly FindDocument[], query: string): ConversationFindMatch[] {
    const pattern = transcriptTextPattern(query, "giu");
    if (!pattern) return [];
    const next = new Map<string, { source: string; text: string; markdown: boolean }>();
    const matches: ConversationFindMatch[] = [];
    for (const { id, text, markdown, part, toolCallId, fileIndex, diffCell } of this.textDocuments(documents)) {
      const key = JSON.stringify([id, part, toolCallId, fileIndex, diffCell]);
      const previous = this.documents.get(key);
      const entry = previous?.source === text && previous.markdown === markdown
        ? previous
        : { source: text, text: markdown ? markdownText(text) : text, markdown };
      next.set(key, entry);
      let occurrence = 0;
      for (const _match of entry.text.matchAll(pattern)) {
        matches.push({
          messageId: id,
          occurrence,
          ...(part ? { part } : {}),
          ...(toolCallId ? { toolCallId } : {}),
          ...(fileIndex !== undefined ? { fileIndex } : {}),
          ...(diffCell ? { diffCell } : {}),
        });
        occurrence++;
      }
    }
    this.documents = next;
    return matches;
  }
}
