import type { Root, RootContent } from "hast";
import { unified } from "unified";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { diffPageSize, lineDiff, unifiedLineDiff } from "@yomni/ui/line-diff";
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

  const pageable = change.patch !== undefined || !change.before || !change.after;
  const diff = change.patch === undefined
    ? lineDiff(change.before ?? "", change.after ?? "", change.startLine, 0, Infinity)
    : unifiedLineDiff(change.patch, 0, Infinity);
  for (const [row, { left, right }] of diff.rows.entries()) {
    const location = { ...address, part: "file-line" as const,
      ...(pageable ? { diffPage: Math.floor(row / diffPageSize) } : {}) };
    // Unchanged context appears on both sides in split view. Match it once.
    if (left?.changed && left.text)
      documents.push({ ...location, diffCell: `left:${left.line}`, text: left.text });
    if (right?.text)
      documents.push({ ...location, diffCell: `right:${right.line}`, text: right.text });
  }
  return documents;
}

type MatchAddress = Omit<ConversationFindMatch, "occurrence">;
type IndexedDocument = { key: string; address: MatchAddress; text: string };
type MatchGroup = { document: IndexedDocument; start: number; count: number };

function matchKey({ messageId, part, toolCallId, fileIndex, diffPage, diffCell }: MatchAddress) {
  return JSON.stringify([messageId, part, toolCallId, fileIndex, diffPage, diffCell]);
}

/** A result stores one count per matching document, even for frequent terms. */
export class ConversationFindResults {
  constructor(readonly count: number, private readonly groups: readonly MatchGroup[]) {}

  at(index: number): ConversationFindMatch | undefined {
    if (index < 0 || index >= this.count) return undefined;
    const group = this.groups.findLast(({ start }) => start <= index)!;
    return { ...group.document.address, occurrence: index - group.start };
  }

  indexOf(match: ConversationFindMatch): number {
    const key = matchKey(match);
    const group = this.groups.find(({ document }) => document.key === key);
    return group && match.occurrence < group.count ? group.start + match.occurrence : -1;
  }
}

export class ConversationFindIndex {
  private documents = new Map<string, IndexedDocument & { source: string; markdown: boolean }>();
  private indexed: IndexedDocument[] = [];
  private previous?: readonly FindDocument[];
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

  private prepare(documents: readonly FindDocument[]) {
    if (documents !== this.previous) {
      const next = new Map<string, IndexedDocument & { source: string; markdown: boolean }>();
      this.indexed = this.textDocuments(documents).map(
        ({ id, text, markdown, part, toolCallId, fileIndex, diffPage, diffCell }) => {
          const address = {
            messageId: id,
            ...(part ? { part } : {}),
            ...(toolCallId ? { toolCallId } : {}),
            ...(fileIndex !== undefined ? { fileIndex } : {}),
            ...(diffPage !== undefined ? { diffPage } : {}),
            ...(diffCell ? { diffCell } : {}),
          };
          const key = matchKey(address);
          const previous = this.documents.get(key);
          const entry = previous?.source === text && previous.markdown === markdown
            ? previous
            : { key, address, source: text, text: markdown ? markdownText(text) : text, markdown };
          next.set(key, entry);
          return entry;
        },
      );
      this.documents = next;
      this.previous = documents;
    }
    return this.indexed;
  }

  find(documents: readonly FindDocument[], query: string): ConversationFindResults {
    const pattern = transcriptTextPattern(query, "giu");
    if (!pattern) return new ConversationFindResults(0, []);
    let total = 0;
    const groups: MatchGroup[] = [];
    for (const document of this.prepare(documents)) {
      let count = 0;
      while (pattern.test(document.text)) count++;
      if (!count) continue;
      groups.push({ document, start: total, count });
      total += count;
    }
    return new ConversationFindResults(total, groups);
  }
}
