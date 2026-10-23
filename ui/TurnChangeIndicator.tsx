import React from "react";
import { Button } from "@pal/ui";
import { Tooltip } from "@pal/ui/tooltip";
import { useUi } from "@pal/ui/provider";
import type { PluginToolRendererProps } from "@pal/contracts";

type IndicatorData = {
  kind: "indicator";
  reviewScope?: string;
  runId?: string;
  files: { path: string; added: number; removed: number }[];
  pendingPaths?: string[];
  added?: number;
  removed?: number;
};

export function TurnChangeIndicator(props: PluginToolRendererProps) {
  const { theme } = useUi();
  const data = props.data as IndicatorData;
  if (!data.runId || !data.files?.length) return null;
  const chinese = props.locale === "zh";
  const pending = new Set(data.pendingPaths ?? []);
  const open = () => void props.act?.("open", data.runId);
  const detail = (
    <div className="turn-change-indicator-files">
      {data.files.slice(0, 8).map((file) => (
        <div key={file.path}>
          <span>
            {file.path}
            {pending.has(file.path)
              ? chinese
                ? " · 生成中"
                : " · generating"
              : ""}
          </span>
          <small>
            <span className="added">+{file.added}</span>
            <span className="removed">−{file.removed}</span>
          </small>
        </div>
      ))}
      {data.files.length > 8 && <div>…</div>}
    </div>
  );
  return (
    <Tooltip content={detail} theme={theme === "light" ? "dark" : "light"}>
      <Button
        variant="ghost"
        size="small"
        className="turn-change-indicator"
        onClick={() => void open()}
        aria-label={
          chinese
            ? "查看本轮已记录的改动"
            : "View recorded changes in this turn"
        }
      >
        <span>
          {chinese
            ? `${data.files.length} 个文件${pending.size ? "预计改动" : "已改动"}`
            : `${data.files.length} files ${pending.size ? "being edited" : "changed"}`}
        </span>
        <span className="added">+{data.added ?? 0}</span>
        <span className="removed">−{data.removed ?? 0}</span>
      </Button>
    </Tooltip>
  );
}
