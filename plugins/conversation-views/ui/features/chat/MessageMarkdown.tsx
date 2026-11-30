import { MarkdownImage, isLocalImage } from "./MarkdownImage";
import {
  lazy,
  Suspense,
  memo,
  useEffect,
  useState,
  useRef,
  type ReactElement,
} from "react";
import { MarkdownView, type MarkdownComponents } from "@yomni/ui/markdown";
import { defaultUrlTransform } from "react-markdown";
import remarkBreaks from "remark-breaks";
import "katex/dist/katex.min.css";
import { MarkdownCode, MarkdownTable } from "./MarkdownElements";
import { PreviewLink } from "@yomni/ui-runtime";
import { InlineFileCode } from "./InlineFileCode";
import { parseFileReference } from "@yomni/ui/files";
import { parseConversationLink } from "@yomni/contracts/application-ui";
import { openConversationLinkEvent } from "../../app/conversation-link-event";
// Match Codex's tighter spacing marker for adjacent paragraphs containing Han text.
function containsHan(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  const value = node as { value?: unknown; children?: unknown[] };
  return (
    (typeof value.value === "string" && /\p{Script=Han}/u.test(value.value)) ||
    (Array.isArray(value.children) && value.children.some(containsHan))
  );
}
const Paragraph: NonNullable<MarkdownComponents["p"]> = ({
  node,
  children,
  ...props
}) => (
  <p {...props} data-markdown-han-text={containsHan(node) || undefined}>
    {children}
  </p>
);
import { messageContentParts } from "../../content/message-content";
const MessageContent = lazy(() =>
  import("@yomni/ui-runtime").then((module) => ({
    default: module.MessageContent,
  })),
);
import { MarkdownDocument } from "./MarkdownDocument";
const MessageLink: NonNullable<MarkdownComponents["a"]> = (props) => {
  const { node: _node, href, children, ...rest } = props;
  return href && parseConversationLink(href) ? (
    <a {...rest} href={href} onClick={(event) => {
      event.preventDefault();
      window.dispatchEvent(new CustomEvent(openConversationLinkEvent, { detail: href }));
    }}>{children}</a>
  ) : <PreviewLink {...props} />;
};
const components = {
  p: Paragraph,
  a: MessageLink,
  pre: MarkdownCode,
  table: MarkdownTable,
  img: MarkdownImage,
  code: InlineFileCode,
};
const urlTransform = (url: string, key: string) =>
  (key === "src" && isLocalImage(url)) ||
  (key === "href" && (!!parseConversationLink(url) || !!parseFileReference(url) || url.startsWith("file:")))
    ? url
    : defaultUrlTransform(url);
const cache = new Map<string, ReactElement>();
let cachedCharacters = 0;
function renderedMarkdown(content: string, live = false): ReactElement {
  // Never parse a large document on the UI thread. The worker keeps stable
  // blocks, preserving React state and DOM while the changing tail streams.
  if (content.length > 2_048 && typeof window !== "undefined")
    return (
      <MarkdownDocument
        content={content}
        components={components as unknown as MarkdownComponents}
        urlTransform={urlTransform}
        live={live}
      />
    );
  const cached = live ? undefined : cache.get(content);
  if (cached) {
    cache.delete(content);
    cache.set(content, cached);
    return cached;
  }
  const result = MarkdownView({
    children: content,
    remarkPlugins: [remarkBreaks],
    // The UI package and desktop resolve separate React declaration instances.
    components: components as unknown as MarkdownComponents,
    urlTransform,
  });
  // Bound cache by text volume as well as entry count; skip oversized entries.
  if (!live && content.length <= 50_000) {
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
  embeds = false,
}: {
  content: string;
  live?: boolean;
  embeds?: boolean;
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
  const shown = live && content.startsWith(display) ? display : content;
  if (!embeds) return renderedMarkdown(shown, live);
  const parts = messageContentParts(shown);
  if (!parts.some((part) => "tag" in part))
    return renderedMarkdown(shown, live);
  return (
    <>
      {parts.map((part, index) =>
        "text" in part ? (
          <div key={index}>{renderedMarkdown(part.text, live)}</div>
        ) : live ? (
          <div key={index} role="status">
            Preparing interactive content…
          </div>
        ) : (
          <Suspense
            key={`${index}:${part.tag}:${part.resource}`}
            fallback={<div role="status">Loading plugin content…</div>}
          >
            <MessageContent tag={part.tag} resource={part.resource} />
          </Suspense>
        ),
      )}
    </>
  );
});
