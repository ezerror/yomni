import { MarkdownImage, isLocalImage } from "./MarkdownImage";
import { memo, useEffect, useState, useRef, type ReactElement } from "react";
import { MarkdownView, type MarkdownComponents } from "@anypal/ui/markdown";
import { defaultUrlTransform } from "react-markdown";
import "katex/dist/katex.min.css";
import { MarkdownCode, MarkdownTable } from "./MarkdownElements";
import { PreviewLink } from "../panels/PreviewLink";
import { InlineFileCode } from "./InlineFileCode";
import { parseFileReference } from "@anypal/ui/files";
// Match Codex's tighter spacing marker for adjacent paragraphs containing Han text.
function containsHan(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  const value = node as { value?: unknown; children?: unknown[] };
  return (typeof value.value === "string" && /\p{Script=Han}/u.test(value.value)) ||
    (Array.isArray(value.children) && value.children.some(containsHan));
}
const Paragraph: NonNullable<MarkdownComponents["p"]> = ({ node, children, ...props }) => (
  <p {...props} data-markdown-han-text={containsHan(node) || undefined}>{children}</p>
);
const components = {
  p: Paragraph,
  a: PreviewLink,
  pre: MarkdownCode,
  table: MarkdownTable,
  img: MarkdownImage,
  code: InlineFileCode,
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
    // The UI package and desktop resolve separate React declaration instances.
    components: components as unknown as MarkdownComponents,
    urlTransform: (url, key) =>
      (key === "src" && isLocalImage(url)) ||
      (key === "href" && (!!parseFileReference(url) || url.startsWith("file:")))
        ? url
        : defaultUrlTransform(url),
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
