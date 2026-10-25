import React, { useMemo } from "react";
import { File, FileDiff, type FileDiffOptions } from "@pierre/diffs/react";
import { pierreThemeStyles, pierreThemeVariables } from "@anypal/ui/files";
import { createReviewDiff, type ReviewDiffFile } from "./diff-model";
import { getFiletypeFromFileName } from "@pierre/diffs";
import { bundledLanguages } from "./shiki-runtime";

/** Converts review snapshots to the renderer's file inputs; no data fetching here. */
export const ReviewDiff = React.memo(function ReviewDiff({
  file,
  split,
  dark,
  words,
  full,
  whitespace,
  label,
}: {
  file: ReviewDiffFile;
  split: boolean;
  dark: boolean;
  words: boolean;
  full: boolean;
  whitespace: boolean;
  label: string;
}) {
  const fileDiff = useMemo(() => {
    if (file.unavailable === "complex") return undefined;
    const language = getFiletypeFromFileName(file.path);
    return {
      ...createReviewDiff(file, whitespace),
      lang: Object.hasOwn(bundledLanguages, language)
        ? language
        : ("text" as const),
    };
  }, [
    file.path,
    file.before,
    file.after,
    file.status,
    file.unavailable,
    whitespace,
  ]);
  const options = useMemo<FileDiffOptions<undefined, undefined>>(
    () => ({
      theme: { light: "pierre-light", dark: "pierre-dark" },
      themeType: dark ? "dark" : "light",
      diffStyle: split ? "split" : "unified",
      diffIndicators: "bars",
      disableFileHeader: true,
      lineDiffType: words ? "word-alt" : "none",
      expandUnchanged: full,
      hunkSeparators: "simple",
      overflow: "scroll",
      preferredHighlighter: "shiki-js",
      unsafeCSS: pierreThemeStyles,
    }),
    [split, dark, words, full],
  );
  return (
    <div className="review-diff" data-status={file.status} aria-label={label}>
      {fileDiff ? (
        <FileDiff
          key={`${full}:${words}:${whitespace}`}
          fileDiff={fileDiff}
          options={options}
          style={
            {
              ...pierreThemeVariables,
              background: "var(--mu-page)",
              "--diffs-font-size": "13px",
              "--diffs-line-height": "22px",
            } as React.CSSProperties
          }
        />
      ) : (
        <div className={`review-source-fallback${split ? " split" : ""}`}>
          {(split
            ? [file.before ?? "", file.after ?? ""]
            : [
                file.status === "deleted"
                  ? (file.before ?? "")
                  : (file.after ?? ""),
              ]
          ).map((contents, index) => (
            <File
              key={index}
              style={{ ...pierreThemeVariables, background: "var(--mu-page)" }}
              file={{ name: file.path, contents, lang: "text" }}
              options={{
                theme: options.theme,
                themeType: options.themeType,
                disableFileHeader: true,
                overflow: "scroll",
                unsafeCSS: pierreThemeStyles,
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
});
