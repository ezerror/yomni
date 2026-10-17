import { currentPluginId, currentContributionId } from "@modera/contracts";
import { Tooltip } from "@modera/ui";
import { useState } from "react";
import { ChevronDown, FileDiff } from "@modera/ui/icons";
import type { RunChangesSummary } from "@modera/contracts";
import { useTranslation } from "react-i18next";
import { usePanels } from "../panels/PanelProvider";
import { usePluginUi } from "../plugin-ui/PluginUiProvider";
import "./turn-changes.css";

export function TurnChanges({ summary }: { summary: RunChangesSummary }) {
  const { i18n } = useTranslation(),
    zh = i18n.language.startsWith("zh");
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
    panels.open(panelId, zh ? "本轮变更" : "Turn changes", resource);
    panels.moveToRegion(JSON.stringify([panelId, resource ?? ""]), "right");
  };
  const single = summary.files.length === 1 ? summary.files[0] : undefined;
  return (
    <section
      className="turn-changes"
      aria-label={zh ? "本轮文件变更" : "Files changed this turn"}
    >
      <header>
        <span className="turn-changes-icon">
          <FileDiff size={21} />
        </span>
        <button
          className="turn-changes-open"
          disabled={!available}
          onClick={() => open(single?.resource ?? summary.resource)}
        >
          <strong title={single?.path}>
            {single
              ? (zh ? "已修改 " : "Edited ") + single.path.split(/[\\/]/).at(-1)
              : zh
                ? `已修改 ${summary.files.length} 个文件`
                : `Edited ${summary.files.length} files`}
          </strong>
          <span className="turn-changes-subtitle">
            <span className="turn-changes-counts">
              <span className="added">+{summary.added}</span>
              <span className="removed">−{summary.removed}</span>
            </span>
            <span className="turn-changes-hover">
              {zh ? "查看变更" : "View changes"} →
            </span>
          </span>
        </button>
        <Tooltip
          content={
            !available
              ? zh
                ? "请启用变更记录插件后查看"
                : "Enable the changes plugin to review"
              : undefined
          }
        >
          <button
            className="turn-changes-review"
            disabled={!available}

            onClick={() => open()}
          >
            {zh ? "查看变更" : "Review changes"}
          </button>
        </Tooltip>
      </header>
      {!single && (
        <div className="turn-changes-files">
          {(all ? summary.files : summary.files.slice(0, 3)).map((file) => (
            <button
              key={file.path}

              disabled={!available}
              onClick={() => open(file.resource ?? summary.resource)}
            >
              <span className="turn-changes-path" title={file.path}>
                <span>{file.path.split(/[\\/]/).at(-1)}</span>
                {/[\\/]/.test(file.path) && (
                  <small>{file.path.replace(/[^\\/]+$/, "")}</small>
                )}
              </span>
              {file.unavailable ? (
                <small>—</small>
              ) : (
                <small className="turn-changes-counts">
                  <span className="added">+{file.added}</span>
                  <span className="removed">−{file.removed}</span>
                </small>
              )}
            </button>
          ))}
        </div>
      )}
      {summary.incomplete && (
        <p className="turn-changes-note">
          {zh
            ? "部分变更未记录，以上为已记录的文件。"
            : "Some changes were not recorded."}
        </p>
      )}
      {summary.files.length > 3 && (
        <footer>
          <button onClick={() => setAll(!all)} aria-expanded={all}>
            {all
              ? zh
                ? "收起文件"
                : "Collapse files"
              : zh
                ? `再显示 ${summary.files.length - 3} 个文件`
                : `Show ${summary.files.length - 3} more ${summary.files.length - 3 === 1 ? "file" : "files"}`}
            <ChevronDown
              size={13}
              style={{ transform: all ? "rotate(180deg)" : undefined }}
            />
          </button>
        </footer>
      )}
    </section>
  );
}
