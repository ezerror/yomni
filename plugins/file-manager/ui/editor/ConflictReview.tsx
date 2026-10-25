import React, { useMemo } from "react";
import { Button, Tooltip } from "@anypal/ui";
import {
  File,
  FileDiff,
  Virtualizer,
  type FileDiffOptions,
} from "@pierre/diffs/react";
import {
  getFiletypeFromFileName,
  parseDiffFromFile,
  type FileContents,
  type FileDiffMetadata,
} from "@pierre/diffs";
import { pierreThemeStyles, pierreThemeVariables } from "@anypal/ui/files";
import type { FileTab } from "../state/file-tabs";
import { conflictReview, type ConflictAction } from "../state/file-conflict";
import { conflictText } from "../state/conflict-messages";
import { bundledLanguages } from "./shiki-runtime";

let nextKey = 0;
type ReviewModel = {
  oldFile: FileContents;
  newFile: FileContents;
  diff?: FileDiffMetadata;
};
const models = new WeakMap<
  NonNullable<FileTab["conflict"]>,
  { oldContent: string; newContent: string; model: ReviewModel }
>();
export const ConflictReview = React.memo(function ConflictReview({
  tab,
  dark,
  locale,
  busy,
  visible,
  onResolve,
}: {
  tab: FileTab;
  dark: boolean;
  locale: string;
  busy: boolean;
  visible: boolean;
  onResolve(action: ConflictAction): void;
}) {
  const review = conflictReview(tab)!;
  const model = useMemo(() => {
    if (!visible) return undefined;
    const cached = models.get(tab.conflict!);
    if (
      cached?.oldContent === review.oldContent &&
      cached.newContent === review.newContent
    )
      return cached.model;
    const key = `conflict:${++nextKey}`;
    const detected = getFiletypeFromFileName(tab.file.path);
    const lang =
      review.oldContent.length + review.newContent.length <= 1024 * 1024 &&
      Object.hasOwn(bundledLanguages, detected)
        ? detected
        : "text";
    const oldFile = {
      name: tab.file.path,
      contents: review.oldContent,
      lang,
      cacheKey: `${key}:old`,
    };
    const newFile = {
      name: tab.file.path,
      contents: review.newContent,
      lang,
      cacheKey: `${key}:new`,
    };
    // Bound diff work on the UI thread. Keep complete source available when it is complex.
    let model: ReviewModel = { oldFile, newFile };
    try {
      if (review.oldContent.length + review.newContent.length <= 1024 * 1024) {
        // The renderer types the non-aborting overload; jsdiff supports this
        // structural option and an aborted parse is handled by the source fallback.
        const patchOptions = { context: 3, timeout: 60 };
        model = {
          oldFile,
          newFile,
          diff: parseDiffFromFile(oldFile, newFile, patchOptions),
        };
      }
    } catch {
      // Preserve both sources when bounded patch construction cannot finish.
    }
    models.set(tab.conflict!, {
      oldContent: review.oldContent,
      newContent: review.newContent,
      model,
    });
    return model;
  }, [
    tab.file.path,
    tab.conflict,
    review.oldContent,
    review.newContent,
    visible,
  ]);
  const options = useMemo<FileDiffOptions<undefined, undefined>>(
    () => ({
      theme: { light: "pierre-light", dark: "pierre-dark" },
      themeType: dark ? "dark" : "light",
      diffStyle: "unified",
      diffIndicators: "bars",
      disableFileHeader: true,
      lineDiffType: "word-alt",
      expandUnchanged: false,
      overflow: "scroll",
      preferredHighlighter: "shiki-js",
      unsafeCSS: pierreThemeStyles,
    }),
    [dark],
  );
  const sourceOptions = {
    theme: options.theme,
    themeType: options.themeType,
    disableFileHeader: true,
    overflow: "scroll" as const,
    preferredHighlighter: "shiki-js" as const,
    unsafeCSS: pierreThemeStyles,
  };
  const t = (key: Parameters<typeof conflictText>[1]) =>
    conflictText(locale, key);
  if (!model) return null;
  return (
    <section className="conflict-review" aria-label={t("conflict.title")}>
      <div className="conflict-caption" role="status">
        <span>{t("conflict.title")}</span>
        <span>
          {t(review.oldIsDisk ? "conflict.diskOld" : "conflict.diskNew")}
        </span>
      </div>
      <Virtualizer
        className="conflict-source"
        style={
          {
            ...pierreThemeVariables,
            background: "var(--mu-page)",
            "--diffs-font-size": "13px",
            "--diffs-line-height": "22px",
          } as React.CSSProperties
        }
      >
        {model.diff ? (
          <FileDiff
            fileDiff={model.diff}
            options={options}
            style={{ ...pierreThemeVariables, background: "var(--mu-page)" }}
          />
        ) : (
          <>
            <p>{t("conflict.tooComplex")}</p>
            <h3>{t("conflict.old")}</h3>
            <File
              file={model.oldFile}
              options={sourceOptions}
              style={{ ...pierreThemeVariables, background: "var(--mu-page)" }}
            />
            <h3>{t("conflict.new")}</h3>
            <File
              file={model.newFile}
              options={sourceOptions}
              style={{ ...pierreThemeVariables, background: "var(--mu-page)" }}
            />
          </>
        )}
      </Virtualizer>
      <footer className="conflict-actions">
        {(["edit", "reject", "accept"] as const).map((action) => (
          <Tooltip
            key={action}
            content={t(
              action === "edit"
                ? "conflict.editHint"
                : action === "reject"
                  ? "conflict.rejectHint"
                  : "conflict.acceptHint",
            )}
          >
            <Button
              variant="outline"
              size="small"
              className={action === "edit" ? undefined : "conflict-" + action}
              disabled={busy || tab.file.readOnly || tab.file.external}
              onClick={() => onResolve(action)}
            >
              {t(
                action === "edit"
                  ? "conflict.edit"
                  : action === "reject"
                    ? "conflict.reject"
                    : "conflict.accept",
              )}
            </Button>
          </Tooltip>
        ))}
      </footer>
    </section>
  );
});
