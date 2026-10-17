import type { Translate } from "../src/i18n";
import React from "react";
import { MarkdownView } from "@pal/ui/markdown";

export const supportsPreview = (path: string) =>
  /\.(html?|md|markdown)$/i.test(path);

function Content({
  path,
  text,
  label,
}: {
  path: string;
  text: string;
  label: string;
}) {
  if (/\.html?$/i.test(path))
    return (
      <iframe
        className="review-preview"
        sandbox=""
        title={label}
        srcDoc={`<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"><meta name="color-scheme" content="light dark">${text}`}
      />
    );
  return (
    <article className="review-markdown" aria-label={label}>
      <MarkdownView
        components={{
          a: ({ children }) => (
            <span className="review-preview-link">{children}</span>
          ),
        }}
      >
        {text}
      </MarkdownView>
    </article>
  );
}

export function RenderedPreview({
  file,
  split,
  t,
}: {
  file: { path: string; before?: string; after?: string; status: string };
  split: boolean;
  t: Translate;
}) {
  const before = t("review.preview.before"),
    after = t("review.preview.after");
  return (
    <div className={`review-rendered${split ? " split" : ""}`}>
      {split && (
        <Content
          path={file.path}
          text={file.before ?? ""}
          label={before}
        />
      )}
      <Content
        path={file.path}
        text={
          !split && file.status === "deleted"
            ? (file.before ?? "")
            : (file.after ?? "")
        }
        label={!split && file.status === "deleted" ? before : after}
      />
    </div>
  );
}
