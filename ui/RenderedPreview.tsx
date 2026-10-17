import type { Translate } from "../src/i18n";
import React from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

export const supportsPreview = (path: string) =>
  /\.(html?|md|markdown)$/i.test(path);

function Content({
  path,
  text,
  label,
  t,
}: {
  path: string;
  text: string;
  label: string;
  t: Translate;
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
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          a: ({ children }) => (
            <span className="review-preview-link">{children}</span>
          ),
          img: ({ alt }) => (
            <span className="review-preview-image">
              {alt || t("review.preview.image")}
            </span>
          ),
        }}
      >
        {text}
      </ReactMarkdown>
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
          t={t}
          path={file.path}
          text={file.before ?? ""}
          label={before}
        />
      )}
      <Content
        t={t}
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
