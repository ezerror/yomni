import React, { useMemo } from "react";
import { MarkdownView } from "@yomni/ui/markdown";
import {
  markdownSourceSelection,
  markMarkdownSource,
} from "./editor/markdown-source-selection";
import type { FileSelection } from "./editor/selection-draft";
import { SelectableTextPreview } from "./SelectableTextPreview";

export function MarkdownFilePreview({
  source,
  zh,
  onOpenLink,
  onQuote,
}: {
  source: string;
  zh: boolean;
  onOpenLink(href: string): void;
  onQuote?: (selection: FileSelection) => Promise<boolean>;
}) {
  const canQuote = Boolean(onQuote);
  const markdown = useMemo(
    () => (
      <MarkdownView
        rehypePlugins={canQuote ? [[markMarkdownSource, source]] : undefined}
        components={{
          a: ({ href, children, ...props }) => (
            <a
              {...props}
              href={href}
              onAuxClick={(event) => {
                if (!href || href.startsWith("#")) return;
                event.preventDefault();
                event.stopPropagation();
                if (event.button === 1) onOpenLink(href);
              }}
              onClick={(event) => {
                if (!href || href.startsWith("#")) return;
                event.preventDefault();
                event.stopPropagation();
                onOpenLink(href);
              }}
            >
              {children}
            </a>
          ),
        }}
      >
        {source}
      </MarkdownView>
    ),
    [canQuote, onOpenLink, source],
  );

  return (
    <SelectableTextPreview
      as="article"
      className="markdown file-markdown-preview"
      source={source}
      zh={zh}
      label={zh ? "引用源文到聊天" : "Quote source in chat"}
      onQuote={onQuote}
      projectSelection={markdownSourceSelection}
    >
      {markdown}
    </SelectableTextPreview>
  );
}
