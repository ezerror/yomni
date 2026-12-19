import {
  Fragment,
  memo,
  startTransition,
  useEffect,
  useRef,
  useState,
} from "react";
import { jsx, jsxs } from "react/jsx-runtime";
import { toJsxRuntime } from "hast-util-to-jsx-runtime";
import { urlAttributes } from "html-url-attributes";
import type { Element, Root, RootContent } from "hast";
import type { MarkdownComponents } from "@yomni/ui/markdown";
import type { MarkdownBlock } from "./markdown-parse";
import { useTranscriptReveal } from "./transcript-reveal";
import { requestMarkdown, cancelMarkdown } from "./markdown-worker-client";
import "./markdown-document.css";

type DocumentResult = {
  source: string;
  blocks: MarkdownBlock[];
  keys: string[];
};
const settled = new Map<string, DocumentResult>();
let cachedCharacters = 0;
function remember(result: DocumentResult) {
  if (result.source.length > 500_000 || settled.has(result.source)) return;
  settled.set(result.source, result);
  cachedCharacters += result.source.length;
  while (settled.size > 4 || cachedCharacters > 1_000_000) {
    const key = settled.keys().next().value!;
    settled.delete(key);
    cachedCharacters -= key.length;
  }
}

function transform(
  node: RootContent,
  urlTransform: (url: string, key: string) => string | undefined,
): RootContent | undefined {
  // No raw HTML, MDX or executable attributes can enter the JSX renderer.
  if (node.type === "raw") return undefined;
  if (node.type === "element") {
    const properties = { ...node.properties };
    for (const [key, tags] of Object.entries(urlAttributes)) {
      if (
        Object.hasOwn(properties, key) &&
        (tags === null || tags.includes(node.tagName))
      )
        properties[key] = urlTransform(String(properties[key] ?? ""), key);
    }
    return {
      ...node,
      properties,
      children: node.children
        .map((child) => transform(child, urlTransform))
        .filter((child): child is Element["children"][number] => !!child),
    };
  }
  return node;
}

const Block = memo(function Block({
  block,
  components,
  urlTransform,
}: {
  block: MarkdownBlock;
  components: MarkdownComponents;
  urlTransform: (url: string, key: string) => string | undefined;
}) {
  const node = transform(block.node, urlTransform);
  const tree: Root = { type: "root", children: node ? [node] : [] };
  return (
    <div className="markdown-render-block">
      {toJsxRuntime(tree, {
        Fragment,
        jsx,
        jsxs,
        components: components as never,
        passKeys: true,
        passNode: true,
        ignoreInvalidStyle: true,
      })}
    </div>
  );
});

export function MarkdownDocument({
  content,
  components,
  urlTransform,
  live = false,
}: {
  content: string;
  components: MarkdownComponents;
  urlTransform: (url: string, key: string) => string | undefined;
  live?: boolean;
}) {
  const owner = useRef({});
  const latest = useRef(content);
  latest.current = content;
  const result = useRef<DocumentResult>(
    (!live && settled.get(content)) || { source: "", blocks: [], keys: [] },
  );
  const isLive = useRef(live);
  isLive.current = live;
  const [display, setDisplay] = useState(result.current);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (failed) return;
    const base = result.current;
    if (base.source === content) {
      if (!live) remember(base);
      return;
    }
    const cached = !live && settled.get(content);
    if (cached) {
      result.current = cached;
      startTransition(() => setDisplay(cached));
      return;
    }
    requestMarkdown(owner.current, content, base.keys, (response) => {
      if ("error" in response) {
        console.warn("[Markdown] Rich rendering unavailable:", response.error);
        setFailed(true);
        return;
      }
      // Append-only streams can display an intermediate result while the next
      // update parses. A rewritten/new message must never show stale content.
      if (!latest.current.startsWith(content)) return;
      const next = {
        source: content,
        blocks: [...base.blocks.slice(0, response.prefix), ...response.blocks],
        keys: response.keys,
      };
      result.current = next;
      if (!isLive.current && latest.current === content) remember(next);
      startTransition(() => setDisplay(next));
    });
  }, [content, live, failed]);
  useEffect(() => {
    const id = owner.current;
    return () => cancelMarkdown(id);
  }, []);
  const current = content.startsWith(display.source) ? display : undefined;
  useTranscriptReveal(failed || !!current?.blocks.length);
  if (failed) return <div className="markdown-plain-fallback">{content}</div>;
  return (
    <div
      className="markdown-document"
      aria-busy={current?.source !== content}
      data-defer-blocks={content.length > 8192 || undefined}
    >
      {current?.blocks.length ? (
        current.blocks.map((block, index) => (
          <Block
            key={index}
            block={block}
            components={components}
            urlTransform={urlTransform}
          />
        ))
      ) : (
        <div role="status" className="markdown-render-pending">
          …
        </div>
      )}
    </div>
  );
}
