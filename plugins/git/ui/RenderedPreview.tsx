import type { Translate } from "../src/i18n";
import React from "react";
import { MarkdownView } from "@anypal/ui/markdown";

export const supportsPreview = (path: string) =>
  /\.(html?|md|markdown)$/i.test(path);

function Content({
  path,
  text,
  label,
  copyCode,
  labels,
}: {
  path: string;
  text: string;
  label: string;
  copyCode: (source: string) => Promise<void>;
  labels: { copy: string; copied: string; copyFailed: string; diagramSource: string };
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
        copyCode={copyCode}
        codeLabels={labels}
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
  copyCode,
}: {
  file: { path: string; before?: string; after?: string; status: string };
  split: boolean;
  t: Translate;
  copyCode: (source: string) => Promise<void>;
}) {
  const before = t("review.preview.before"),
    after = t("review.preview.after");
  const labels = {
    copy: t("review.preview.copyCode"),
    copied: t("review.preview.copiedCode"),
    copyFailed: t("review.preview.copyCodeFailed"),
    diagramSource: t("review.preview.diagramSource"),
  };
  return (
    <div className={`review-rendered${split ? " split" : ""}`}>
      {split && (
        <Content
          path={file.path}
          text={file.before ?? ""}
          label={before}
          copyCode={copyCode}
          labels={labels}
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
        copyCode={copyCode}
        labels={labels}
      />
    </div>
  );
}
