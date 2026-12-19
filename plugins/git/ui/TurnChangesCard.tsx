import React, { useId, useState } from "react";
import { Button, LayoutToggle, ChangeMeter, FileTypeIcon } from "@yomni/ui";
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
import { TurnChangePreview, type PreviewLoader } from "./TurnChangePreview";
import { useReviewPanelPresence } from "./use-review-controller";

const singleFilePresentation = {
  added: { title: "review.summary.singleCreated", icon: FilePlus2 },
  modified: { title: "review.summary.single", icon: FileDiff },
  deleted: { title: "review.summary.singleDeleted", icon: FileMinus2 },
} as const;

export function TurnChangesCard({
  snapshot,
  api,
  loadPanel,
  presentationState,
}: {
  presentationState?: Map<string, unknown>;
  snapshot: PluginSurfaceSnapshot;
  api: PluginFrontendApi;
  loadPanel: PreviewLoader;
}) {
  const summary = snapshot.view.data as RunChangesSummary & {
    reviewScope: string;
    artifact?: string;
  };
  const { controller, hasPanel } = useReviewPanelPresence(summary.reviewScope, presentationState);
  const t = reviewTranslator(snapshot.locale);
  const filesId = useId();
  const [grid, setGrid] = useState(false);
  const [all, setAll] = useState(false);
  const open = async (path?: string, view?: "preview") => {
    try {
      const target = {
        runId: summary.runId,
        ...(path ? { path } : {}),
        ...(view ? { view } : {}),
      };
      await controller.navigate(target, () =>
        api.command.execute("yomni.git.review.open", target),
      );
    } catch {
      await api.toast
        .show({ text: t("review.summary.openFailed"), level: "error" })
        .catch(() => {});
    }
  };
  if (!summary.files.length) return null;
  const maximum = summary.files.reduce((max,file)=>file.unavailable?max:Math.max(max,file.added+file.removed),0);
  const single = summary.files.length === 1 ? summary.files[0] : undefined;
  const presentation = single
    ? (singleFilePresentation[single.status] ?? singleFilePresentation.modified)
    : undefined;
  const ChangeIcon = presentation?.icon ?? FileDiff;
  return (
    <section className="turn-changes" aria-label={t("review.summary.label")}>
      <header className="turn-changes-header">
        <TurnChangePreview
          loadPanel={loadPanel}
          disabled={hasPanel}
          api={api}
          snapshot={snapshot}
          runId={summary.runId}
          path={single?.path}
        >
          <Button
            variant="ghost"
            size="small"
            className="turn-changes-open"
            onClick={() => void open(single?.path)}
          >
            <span className="turn-changes-icon">
              <ChangeIcon size={17} aria-hidden="true" />
            </span>
            <span className="turn-changes-summary">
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
              </span>
            </span>
          </Button>
        </TurnChangePreview>
        <div className="turn-changes-actions">
          {!single && (
            <LayoutToggle
              grid={grid}
              onChange={setGrid}
              listLabel={t("review.summary.list")}
              gridLabel={t("review.summary.grid")}
            />
          )}
          {summary.artifact && (
            <Button
              variant="outline"
              size="small"
              onClick={() => void open(summary.artifact, "preview")}
            >
              <Globe size={14} aria-hidden="true" />
              <span>{t("review.summary.openPage")}</span>
            </Button>
          )}
          <Button variant="outline" size="small" onClick={() => void open()}>
            {t("review.summary.view")}
          </Button>
        </div>
      </header>
      {!single && (
        <div
          className="turn-changes-files"
          data-layout={grid ? "grid" : "list"}
          id={filesId}
        >
          {(all ? summary.files : summary.files.slice(0, 3)).map((file) => (
            <TurnChangePreview
              loadPanel={loadPanel}
              disabled={hasPanel}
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
                <FileTypeIcon path={file.path} />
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

                {!file.unavailable && (
                  <ChangeMeter added={file.added} removed={file.removed} maximum={maximum} />
                )}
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
            className="turn-changes-toggle"
            onClick={() => setAll((expanded) => !expanded)}
            aria-expanded={all}
            aria-controls={filesId}
          >
            {all
              ? t("review.summary.collapse")
              : t(
                  summary.files.length - 3 === 1
                    ? "review.summary.more_one"
                    : "review.summary.more_other",
                ).replace("$", String(summary.files.length - 3))}
            <ChevronDown size={13} aria-hidden="true" />
          </Button>
        </footer>
      )}
    </section>
  );
}
