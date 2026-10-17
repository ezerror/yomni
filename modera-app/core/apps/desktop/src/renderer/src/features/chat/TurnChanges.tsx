import { currentPluginId, currentContributionId } from "@modera/contracts";
import { Tooltip } from "@modera/ui";
import { useState } from "react";
import { ChevronDown, ChevronRight } from "@modera/ui/icons";
import type { RunChangesSummary } from "@modera/contracts";
import { FileTypeIcon } from "@modera/ui/files";
import { useTranslation } from "react-i18next";
import { usePanels } from "../panels/PanelProvider";
import { usePluginUi } from "../plugin-ui/PluginUiProvider";
import "./turn-changes.css";

export function TurnChanges({ summary }: { summary: RunChangesSummary }) {
  const { i18n } = useTranslation(),
    zh = i18n.language.startsWith("zh");
  const panels = usePanels(),
    { descriptors } = usePluginUi();
  const [expanded, setExpanded] = useState(true),
    [all, setAll] = useState(false);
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
        {!single && (
          <button
            className="turn-changes-toggle"
            aria-label={zh ? "展开或收起文件" : "Toggle files"}
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>
        )}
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
      {!single && expanded && (
        <div className="turn-changes-files">
          {(all ? summary.files : summary.files.slice(0, 6)).map((file) => (
            <button
              key={file.path}

              disabled={!available}
              onClick={() => open(file.resource ?? summary.resource)}
            >
              <FileTypeIcon path={file.path} />
              <span className="turn-changes-path" title={file.path}>
                <span>{file.path.split(/[\\/]/).at(-1)}</span>
                {/[\\/]/.test(file.path) && (
                  <small>{file.path.replace(/[^\\/]+$/, "")}</small>
                )}
              </span>
              <small className="turn-changes-status">
                {file.status === "added"
                  ? zh
                    ? "新增"
                    : "Added"
                  : file.status === "deleted"
                    ? zh
                      ? "删除"
                      : "Deleted"
                    : ""}
              </small>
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
      {expanded && summary.files.length > 6 && (
        <footer>
          {expanded && summary.files.length > 6 && (
            <button onClick={() => setAll(!all)}>
              {all
                ? zh
                  ? "显示较少"
                  : "Show fewer"
                : zh
                  ? `显示全部 ${summary.files.length} 个文件`
                  : `Show all ${summary.files.length} files`}
            </button>
          )}
        </footer>
      )}
    </section>
  );
}
