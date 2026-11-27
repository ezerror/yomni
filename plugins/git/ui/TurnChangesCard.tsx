import React, { useState } from "react";
import { Button } from "@yomni/ui";
import {
  ChevronDown,
  FileDiff,
  FileMinus2,
  FilePlus2,
  Globe,
} from "@yomni/ui/icons";

import type {
  PluginFrontendApi,
  PluginSurfaceSnapshot,
  RunChangesSummary,
} from "@yomni/contracts";
import { reviewTranslator } from "../src/i18n";
import { TurnChangePreview } from "./TurnChangePreview";
import { useReviewController } from "./use-review-controller";

const singleFilePresentation = {
  added: { title: "review.summary.singleCreated", icon: FilePlus2 },
  modified: { title: "review.summary.single", icon: FileDiff },
  deleted: { title: "review.summary.singleDeleted", icon: FileMinus2 },
} as const;

export function TurnChangesCard({
  snapshot,
  api,
}: {
  snapshot: PluginSurfaceSnapshot;
  api: PluginFrontendApi;
}) {
  const summary = snapshot.view.data as RunChangesSummary & {
    reviewScope: string;
    artifact?: string;
  };
  const { controller, panels } = useReviewController(summary.reviewScope);
  const t = reviewTranslator(snapshot.locale);
  const [all, setAll] = useState(false);
  const open = async (path?: string, view?: "preview") => {
    try {
      const target = {
        runId: summary.runId,
        ...(path ? { path } : {}),
        ...(view ? { view } : {}),
      };
      await controller.navigate(
        target,
        () =>
          api.command.execute("yomni.git.review.open", target),
      );
    } catch {
      await api.toast
        .show({ text: t("review.summary.openFailed"), level: "error" })
        .catch(() => {});
    }
  };
  if (!summary.files.length) return null;
  const single = summary.files.length === 1 ? summary.files[0] : undefined;
  const presentation = single
    ? singleFilePresentation[single.status] ?? singleFilePresentation.modified
    : undefined;
  const ChangeIcon = presentation?.icon ?? FileDiff;
  return (
    <section className="turn-changes" aria-label={t("review.summary.label")}>
      <TurnChangePreview
        disabled={panels > 0}
        api={api}
        snapshot={snapshot}
        runId={summary.runId}
        path={single?.path}
      >
        <header>
          <span className="turn-changes-icon">
            <ChangeIcon size={16} aria-hidden="true" />
          </span>
          <Button
            variant="ghost"
            size="small"
            className="turn-changes-open"
            onClick={() => void open(single?.path)}
          >
            <strong>
              {single && presentation
                ? t(presentation.title).replace(
                    "$",
                    single.path.split(/[\\/]/).at(-1) ?? single.path,
                  )
                : t("review.summary.changed_other").replace(
                    "$",
                    String(summary.files.length),
                  )}
            </strong>

            <span className="turn-changes-subtitle">
              <span className="turn-changes-counts">
                <span className="added">+{summary.added}</span>
                <span className="removed">−{summary.removed}</span>
              </span>
              <span className="turn-changes-hover">
                {t("review.summary.view")} →
              </span>
            </span>
          </Button>
          <div className="turn-changes-actions">
            {summary.artifact && (
              <Button
                variant="ghost"
                size="small"
                className="turn-changes-artifact"
                onClick={() => void open(summary.artifact, "preview")}
              >
                <Globe size={13} />
                {t("review.summary.openPage")}
              </Button>
            )}
            <Button
              variant="ghost"
              size="small"
              className="turn-changes-review"
              onClick={() => void open()}
            >
              {t("review.summary.view")}
            </Button>
          </div>
        </header>
      </TurnChangePreview>
      {!single && (
        <div className="turn-changes-files">
          {(all ? summary.files : summary.files.slice(0, 3)).map((file) => (
            <TurnChangePreview
              disabled={panels > 0}
              key={file.path}
              api={api}
              snapshot={snapshot}
              runId={summary.runId}
              path={file.path}
            >
              <Button
                variant="ghost"
                size="small"
                className="turn-changes-file"
                onClick={() => void open(file.path)}
              >
                <span className="turn-changes-path" aria-label={file.path}>
                  {/[\\/]/.test(file.path) && (
                    <span className="turn-changes-directory" aria-hidden="true">
                      {file.path.replace(/[^\\/]+$/, "").replaceAll("\\", "/")}
                    </span>
                  )}
                  <span className="turn-changes-filename" aria-hidden="true">
                    {file.path.split(/[\\/]/).at(-1)}
                  </span>
                </span>

                {file.unavailable ? (
                  <small>—</small>
                ) : (
                  <small className="turn-changes-counts">
                    <span className="added">+{file.added}</span>
                    <span className="removed">−{file.removed}</span>
                  </small>
                )}
              </Button>
            </TurnChangePreview>
          ))}
        </div>
      )}
      {summary.incomplete && (
        <p className="turn-changes-note">{t("review.summary.incomplete")}</p>
      )}
      {summary.files.length > 3 && (
        <footer>
          <Button
            variant="ghost"
            size="small"
            onClick={() => setAll(!all)}
            aria-expanded={all}
          >
            {all
              ? t("review.summary.collapse")
              : t(
                  summary.files.length - 3 === 1
                    ? "review.summary.more_one"
                    : "review.summary.more_other",
                ).replace("$", String(summary.files.length - 3))}
            <ChevronDown
              size={13}
              style={{ transform: all ? "rotate(180deg)" : undefined }}
            />
          </Button>
        </footer>
      )}
    </section>
  );
}
