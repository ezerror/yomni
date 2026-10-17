import { MarkdownImage, isLocalImage } from "./MarkdownImage";
import { memo, useEffect, useState, useRef, type ReactElement } from "react";
import { MarkdownView, type MarkdownComponents } from "@modera/ui/markdown";
import { defaultUrlTransform } from "react-markdown";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import rehypeHighlight from "rehype-highlight";
import "katex/dist/katex.min.css";
import { MarkdownCode, MarkdownTable } from "./MarkdownElements";
import { PreviewLink } from "../panels/PreviewLink";
const components = {
  a: PreviewLink,
  pre: MarkdownCode,
  table: MarkdownTable,
  img: MarkdownImage,
  code: ({
    children,
    className,
  }: {
    children?: React.ReactNode;
    className?: string | undefined;
  }) => {
    const path = typeof children === "string" ? children.trim() : "";
    return !className && isLocalImage(path) ? (
      <MarkdownImage src={path} alt={path.split(/[\\/]/).at(-1)} />
    ) : (
      <code className={className}>{children}</code>
    );
  },
};
const cache = new Map<string, ReactElement>();
let cachedCharacters = 0;
function renderedMarkdown(content: string): ReactElement {
  const cached = cache.get(content);
  if (cached) {
    cache.delete(content);
    cache.set(content, cached);
    return cached;
  }
  const result = MarkdownView({
    children: content,
    remarkPlugins: [remarkMath],
    rehypePlugins: [
      [rehypeKatex, { throwOnError: false, trust: false }],
      [
        rehypeHighlight,
        { detect: false, ignoreMissing: true, plainText: ["mermaid"] },
      ],
    ],
    // The UI package and desktop resolve separate React declaration instances.
    components: components as unknown as MarkdownComponents,
    urlTransform: (url, key) =>
      key === "src" && isLocalImage(url) ? url : defaultUrlTransform(url),
  });
  // Bound cache by text volume as well as entry count; skip oversized entries.
  if (content.length <= 500_000) {
    cache.set(content, result);
    cachedCharacters += content.length;
    while (cache.size > 64 || cachedCharacters > 2_000_000) {
      const key = cache.keys().next().value!;
      cache.delete(key);
      cachedCharacters -= key.length;
    }
  }
  return result;
}
/** Coalesce live deltas without delaying settled messages or their actions. */
export const MessageMarkdown = memo(function MessageMarkdown({
  content,
  live = false,
}: {
  content: string;
  live?: boolean;
}) {
  const [display, setDisplay] = useState(content);
  const latest = useRef(content);
  latest.current = content;
  useEffect(() => {
    if (!live) {
      setDisplay(content);
      return;
    }
    const timer = window.setInterval(
      () => setDisplay(latest.current),
      content.length >= 100_000 ? 300 : 100,
    );
    return () => window.clearInterval(timer);
  }, [live, content.length >= 100_000]);
  return renderedMarkdown(
    live && content.startsWith(display) ? display : content,
  );
});
