import type { Root, RootContent } from "hast";
import { unified } from "unified";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { messageContentParts } from "../../content/message-content";
import type { ConversationFindMatch, FindDocument } from "./conversation-find-documents";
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

export class ConversationFindIndex {
  private documents = new Map<string, { source: string; text: string; markdown: boolean }>();

  find(documents: readonly FindDocument[], query: string): ConversationFindMatch[] {
    const pattern = transcriptTextPattern(query, "giu");
    if (!pattern) return [];
    const next = new Map<string, { source: string; text: string; markdown: boolean }>();
    const matches: ConversationFindMatch[] = [];
    for (const { id, text, markdown, part, toolCallId } of documents) {
      const key = JSON.stringify([id, part, toolCallId]);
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
        });
        occurrence++;
      }
    }
    this.documents = next;
    return matches;
  }
}
