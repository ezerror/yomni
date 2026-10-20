import { currentPluginId, currentContributionId } from "@modera/contracts";
import { Button, Tooltip } from "@modera/ui";
import { useState } from "react";
import { ChevronDown, FileDiff } from "@modera/ui/icons";
import type { RunChangesSummary } from "@modera/contracts";
import { useTranslation } from "react-i18next";
import { usePanels } from "../panels/PanelProvider";
import { usePluginUi } from "../plugin-ui/PluginUiProvider";
import "./turn-changes.css";
import { TurnChangePreview } from "./TurnChangePreview";

export function TurnChanges({ summary }: { summary: RunChangesSummary }) {
  const { t } = useTranslation("core");
  const panels = usePanels(),
    { descriptors } = usePluginUi();
  const [all, setAll] = useState(false);
  const panelId = currentContributionId(summary.panelId);
  const owner = currentPluginId(summary.owner);
  const available = descriptors.some(
    (item) =>
      item.id === panelId && item.owner === owner && item.slot === "panel",
  );
  const open = (resource = summary.resource) => {
    panels.open(panelId, t("review.summary.title"), resource);
    panels.moveToRegion(JSON.stringify([panelId, resource ?? ""]), "right");
  };
  const single = summary.files.length === 1 ? summary.files[0] : undefined;
  return (
    <section className="turn-changes" aria-label={t("review.summary.label")}>
      <TurnChangePreview
        panelId={panelId}
        owner={owner}
        resource={available ? single?.previewResource : undefined}
      >
        <header>
          <span className="turn-changes-icon">
            <FileDiff size={16} />
          </span>
          <Button
            variant="ghost"
            size="small"
            className="turn-changes-open"
            disabled={!available}
            onClick={() => open(single?.resource ?? summary.resource)}
          >
            <Tooltip
              content={single?.previewResource ? undefined : single?.path}
            >
              <strong>
                {single
                  ? t("review.summary.single", {
                      file: single.path.split(/[\\/]/).at(-1),
                    })
                  : t("review.summary.edited", { count: summary.files.length })}
              </strong>
            </Tooltip>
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
          <Tooltip
            content={!available ? t("review.summary.enable") : undefined}
          >
            <Button
              variant="ghost"
              size="small"
              className="turn-changes-review"
              disabled={!available}

              onClick={() => open()}
            >
              {t("review.summary.view")}
            </Button>
          </Tooltip>
        </header>
      </TurnChangePreview>
      {!single && (
        <div className="turn-changes-files">
          {(all ? summary.files : summary.files.slice(0, 3)).map((file) => (
            <TurnChangePreview
              key={file.path}
              panelId={panelId}
              owner={owner}
              resource={available ? file.previewResource : undefined}
            >
              <Button
                variant="ghost"
                size="small"
                className="turn-changes-file"
                disabled={!available}
                onClick={() => open(file.resource ?? summary.resource)}
              >
                <Tooltip content={file.previewResource ? undefined : file.path}>
                  <span className="turn-changes-path" aria-label={file.path}>
                    {/[\\/]/.test(file.path) && (
                      <span
                        className="turn-changes-directory"
                        aria-hidden="true"
                      >
                        {file.path
                          .replace(/[^\\/]+$/, "")
                          .replaceAll("\\", "/")}
                      </span>
                    )}
                    <span className="turn-changes-filename" aria-hidden="true">
                      {file.path.split(/[\\/]/).at(-1)}
                    </span>
                  </span>
                </Tooltip>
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
              : t("review.summary.more", { count: summary.files.length - 3 })}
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
