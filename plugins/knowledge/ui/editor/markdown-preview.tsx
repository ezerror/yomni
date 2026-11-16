import React, { useEffect, useState } from "react";
import { MarkdownView, defaultUrlTransform } from "@yomni/ui/markdown";

/** Resolve only document-owned attachments; keep the normal Markdown URL rules. */
export function KnowledgeMarkdown({
  content,
  resolveAsset,
}: {
  content: string;
  resolveAsset(url: string): Promise<string>;
}) {
  const [assets, setAssets] = useState<Record<string, string>>({});
  useEffect(() => {
    let active = true;
    const references = [
      ...new Set(content.match(/yomni-asset:[a-zA-Z0-9-]+/g) ?? []),
    ];
    void Promise.all(
      references.map(async (url) => {
        try {
          return [url, await resolveAsset(url)] as const;
        } catch {
          return [url, ""] as const;
        }
      }),
    ).then((entries) => {
      if (active) setAssets(Object.fromEntries(entries));
    });
    return () => {
      active = false;
    };
  }, [content, resolveAsset]);
  return (
    <MarkdownView
      urlTransform={(url, key) =>
        key === "src" && url.startsWith("yomni-asset:")
          ? (assets[url] ?? "")
          : defaultUrlTransform(url)
      }
    >
      {content}
    </MarkdownView>
  );
}
