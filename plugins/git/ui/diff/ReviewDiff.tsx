import { ReviewDiffCache } from "../HighlightPool";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { File, FileDiff, VirtualizerContext, useWorkerPool, type FileDiffOptions } from "@pierre/diffs/react";
import { DEFAULT_VIRTUAL_FILE_METRICS, type DiffLineAnnotation, type SelectedLineRange } from "@pierre/diffs";
import type { Attachment } from "@yomni/contracts";
import { pierreThemeStyles, pierreThemeVariables } from "@yomni/ui/files";
import { createReviewDiff, type ReviewDiffFile } from "./diff-model";
import { getFiletypeFromFileName } from "@pierre/diffs";
import { bundledLanguages } from "./shiki-runtime";
import type {
  AnnotationSelection,
  SaveAnnotation,
} from "../../src/review-annotations";
import type { Translate } from "../../src/i18n";
import { ReviewAnnotationCard } from "./ReviewAnnotationCard";

export type AnnotationTarget = AnnotationSelection & {
  id: string;
  edit?: boolean;
};
type CommentFile = Attachment & {
  codeReviewAnnotation: NonNullable<Attachment["codeReviewAnnotation"]>;
};
type Row = {
  selection: AnnotationSelection;
  file?: CommentFile;
  editing?: boolean;
  focus?: boolean;
};
const pierreSide = (side: AnnotationSelection["side"]) =>
  side === "before" ? "deletions" : "additions";
const annotationStyles = `${pierreThemeStyles}
:host, [data-diff] {
  --diffs-selection-base: var(--yomni-ink);
  --diffs-bg-selection-override: color-mix(in srgb, var(--yomni-ink) 60%, var(--yomni-page));
  --diffs-bg-selection-number-override: color-mix(in srgb, var(--yomni-ink) 55%, var(--yomni-page));
}
[data-line-annotation][data-selected-line] {
  --diffs-bg-selection-override: color-mix(in srgb, var(--yomni-ink) 22%, var(--yomni-page));
}
`;
const editableAnnotationStyles = `${annotationStyles}
[data-diff] :is([data-column-number], [data-gutter-buffer]) {
  padding-right: calc(var(--diffs-line-height, 20px) + 5px);
}
[data-diff] [data-gutter-utility-slot] {
  right: 2px;
}
[data-utility-button] {
  margin-right: 0;
  border-radius: 5px;
  background: var(--yomni-ink);
  color: var(--yomni-page);
}
[data-utility-button]:hover {
  background: color-mix(in srgb, var(--yomni-ink) 88%, var(--yomni-page));
}
`;

function toSelection(
  range: SelectedLineRange,
): AnnotationSelection | undefined {
  if (!range.side || (range.endSide && range.side !== range.endSide)) return;
  return {
    side: range.side === "deletions" ? "before" : "after",
    startLine: Math.min(range.start, range.end),
    endLine: Math.max(range.start, range.end),
  };
}

const reviewMetrics = { ...DEFAULT_VIRTUAL_FILE_METRICS, hunkLineCount: 16 };

/** Converts review snapshots to the renderer's file inputs; no data fetching here. */
export const ReviewDiff = React.memo(function ReviewDiff({
  file,
  first,
  split,
  dark,
  words,
  full,
  whitespace,
  label,
  review,
}: {
  file: ReviewDiffFile;
  first?: boolean;
  split: boolean;
  dark: boolean;
  words: boolean;
  full: boolean;
  whitespace: boolean;
  label: string;
  review?:
    | {
        enabled: boolean;
        files: readonly Attachment[];
        target?: AnnotationTarget | undefined;
        t: Translate;
        save(input: Omit<SaveAnnotation, "runId" | "path">): Promise<unknown>;
        remove(id: string): Promise<unknown>;
      }
    | undefined;
}) {
  const [editing, setEditing] = useState<Row>();
  const target = review?.target;
  const notes = (review?.files ?? []).filter(
    (item): item is CommentFile => !!item.codeReviewAnnotation,
  );
  const focused = notes.find(
    (item) => item.codeReviewAnnotation.id === target?.id,
  );
  const editable = review?.enabled === true;
  const showTarget = !!target;
  const addLabel = review?.t("review.annotation.add");
  useEffect(() => {
    if (!target?.edit || !focused || !editable) return;
    setEditing({ selection: focused.codeReviewAnnotation, file: focused });
  }, [target, focused, editable]);
  const start = useCallback((range: SelectedLineRange) => {
    const selection = toSelection(range);
    if (!selection) return;
    setEditing((current) => current ?? { selection });
  }, []);
  const parse = React.useContext(ReviewDiffCache) ?? createReviewDiff;
  const fileDiff = useMemo(() => {
    if (file.unavailable === "complex") return undefined;
    const language = getFiletypeFromFileName(file.path);
    return {
      ...parse(file, whitespace, !full && !review),
      lang: Object.hasOwn(bundledLanguages, language)
        ? language
        : ("text" as const),
    };
  }, [
    parse,
    file.path,
    file.oldPath,
    full,
    !!review,
    file.before,
    file.after,
    file.status,
    file.unavailable,
    whitespace,
  ]);
  const pool = useWorkerPool();
  const options = useMemo<FileDiffOptions<Row[], undefined>>(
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
      unsafeCSS: editable
        ? editableAnnotationStyles
        : showTarget
          ? annotationStyles
          : pierreThemeStyles,
      onPostRender: (element) => {
        // Inline word changes also produce spans before grammar tokens arrive.
        element.toggleAttribute("data-review-tokenizing", !!(
          pool && fileDiff && fileDiff.lang !== "text" && !pool.getDiffResultCache(fileDiff)
        ));
        if (editable && addLabel)
          element.shadowRoot
            ?.querySelector("[data-utility-button]")
            ?.setAttribute("aria-label", addLabel);
      },
      ...(editable
        ? {
            enableGutterUtility: true,
            enableLineSelection: true,
            lineHoverHighlight: "both",
            onGutterUtilityClick: start,
            onLineSelectionEnd: (range) => {
              if (range && range.start !== range.end) start(range);
            },
          }
        : {}),
    }),
    [split, dark, words, full, editable, showTarget, addLabel, start, pool, fileDiff],
  );
  const rows = new Map<string, DiffLineAnnotation<Row[]>>();
  const addRow = (row: Row) => {
    const side = pierreSide(row.selection.side);
    const lineNumber = row.selection.endLine;
    const key = `${side}:${lineNumber}`;
    const existing = rows.get(key);
    if (existing) existing.metadata.push(row);
    else rows.set(key, { side, lineNumber, metadata: [row] });
  };
  for (const note of notes) {
    if (note.id !== editing?.file?.id || !editable)
      addRow({
        selection: note.codeReviewAnnotation,
        file: note,
        focus: note === focused,
      });
  }
  if (target && !focused) addRow({ selection: target, focus: true });
  if (editing && editable) addRow({ ...editing, editing: true });
  const highlighted = editing?.selection ?? target;
  const content = (
    <div className="review-diff" data-status={file.status} aria-label={label}>
      {fileDiff ? (
        <FileDiff<Row[]>
          key={`${full}:${words}:${whitespace}`}
          metrics={reviewMetrics}
          fileDiff={fileDiff}
          options={options}
          lineAnnotations={[...rows.values()]}
          selectedLines={
            highlighted
              ? {
                  start: highlighted.startLine,
                  end: highlighted.endLine,
                  side: pierreSide(highlighted.side),
                }
              : null
          }
          renderAnnotation={
            review
              ? ({ metadata }) =>
                  metadata.map((row) => {
                    const saved = row.file;
                    const comment = saved?.codeReviewAnnotation;
                    return (
                      <ReviewAnnotationCard
                        key={`${row.editing ? "edit" : "view"}:${saved?.id ?? row.selection.endLine}`}
                        t={review.t}
                        selection={row.selection}
                        focus={row.focus}
                        comment={comment?.comment ?? ""}
                        edit={
                          editable && saved ? () => setEditing(row) : undefined
                        }
                        remove={
                          editable && comment
                            ? () => review.remove(comment.id)
                            : undefined
                        }
                        cancel={() => setEditing(undefined)}
                        save={
                          row.editing
                            ? async (body) => {
                                const { side, startLine, endLine } =
                                  row.selection;
                                await review.save({
                                  side,
                                  startLine,
                                  endLine,
                                  comment: body,
                                  ...(comment && saved
                                    ? {
                                        replacement: {
                                          id: comment.id,
                                          attachmentId: saved.id,
                                        },
                                      }
                                    : {}),
                                });
                                setEditing(undefined);
                              }
                            : undefined
                        }
                      />
                    );
                  })
              : undefined
          }
          style={
            {
              ...pierreThemeVariables,
              background: "var(--yomni-page)",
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
              style={{
                ...pierreThemeVariables,
                background: "var(--yomni-page)",
              }}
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
  // A short initial patch fits in the overscan buffer. A second virtualized
  // layout would replace its visible rows just after the pane is promoted.
  return first && fileDiff?.isPartial &&
    fileDiff.additionLines.length + fileDiff.deletionLines.length <= 160
    ? <VirtualizerContext.Provider value={undefined}>{content}</VirtualizerContext.Provider>
    : content;
});
