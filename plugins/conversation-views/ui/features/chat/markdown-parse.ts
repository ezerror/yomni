import { unified } from "unified";
import remarkBreaks from "remark-breaks";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkRehype from "remark-rehype";
import rehypeKatex from "rehype-katex";
import rehypeHighlight from "rehype-highlight";
import type { Element, Root, RootContent } from "hast";

export interface MarkdownBlock {
  key: string;
  node: RootContent;
}
export interface MarkdownRequest {
  id: number;
  content: string;
  knownKeys: readonly string[];
}
export type MarkdownResponse =
  | {
      id: number;
      keys: string[];
      prefix: number;
      blocks: MarkdownBlock[];
    }
  | { id: number; error: string };

function walk(
  node: Root | RootContent,
  visit: (node: Root | RootContent) => void,
) {
  visit(node);
  if ("children" in node) for (const child of node.children) walk(child, visit);
}

// Enormous generated code remains selectable/copyable in full, without creating
// tens of thousands of highlight spans or running an unbounded grammar on it.
function boundedHighlight() {
  const highlight = rehypeHighlight({ detect: false, plainText: ["mermaid"] });
  return (tree: Root, file: Parameters<typeof highlight>[1]) => {
    const skipped = new Map<Element, Element["properties"]["className"]>();
    walk(tree, (node) => {
      if (node.type !== "element" || node.tagName !== "code") return;
      const text = node.children[0];
      if (text?.type === "text" && text.value.length > 16_000) {
        skipped.set(node, node.properties.className);
        node.properties.className = ["language-mermaid"];
      }
    });
    highlight(tree, file);
    for (const [node, className] of skipped) {
      if (className === undefined) delete node.properties.className;
      else node.properties.className = className;
    }
  };
}

const processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkMath)
  .use(remarkBreaks)
  .use(remarkRehype)
  .use(rehypeKatex, { throwOnError: false, trust: false })
  .use(boundedHighlight);

function fingerprint(text: string): string {
  let a = 0x811c9dc5,
    b = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ code, 0x85ebca6b);
  }
  return `${text.length}:${a >>> 0}:${b >>> 0}`;
}

/** Parse the complete document so late references, lists, tables and math keep
 * their Markdown semantics. Only changed blocks cross the worker boundary. */
export function parseMarkdown(request: MarkdownRequest): MarkdownResponse {
  const tree = processor.runSync(processor.parse(request.content)) as Root;
  walk(tree, (node) => {
    delete node.position;
  });
  const blocks = tree.children
    .filter((node) => node.type !== "text" || node.value.trim())
    .map((node) => ({ node, key: fingerprint(JSON.stringify(node)) }));
  const keys = blocks.map((block) => block.key);
  let prefix = 0;
  while (prefix < keys.length && keys[prefix] === request.knownKeys[prefix])
    prefix++;
  return { id: request.id, keys, prefix, blocks: blocks.slice(prefix) };
}
