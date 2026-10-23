import React from "react";
import { Button } from "@pal/ui";
import { Tooltip } from "@pal/ui/tooltip";
import type { PluginFrontendApi, PluginSurfaceSnapshot } from "@pal/contracts";
import { useReviewController } from "./use-review-controller";

type IndicatorData = {
  kind: "indicator";
  reviewScope?: string;
  runId?: string;
  files: { path: string; added: number; removed: number }[];
  added?: number;
  removed?: number;
};

export function TurnChangeIndicator({
  snapshot,
  api,
}: {
  snapshot: PluginSurfaceSnapshot;
  api: PluginFrontendApi;
}) {
  const data = snapshot.view.data as IndicatorData;
  const { controller } = useReviewController(data.reviewScope ?? "");
  if (!data.runId || !data.files?.length) return null;
  const chinese = snapshot.locale.startsWith("zh");
  const open = () =>
    controller.navigate({ runId: data.runId! }, () =>
      api.command.execute("pal.git.review.open", { runId: data.runId }),
    );
  const detail = (
    <div className="turn-change-indicator-files">
      {data.files.slice(0, 8).map((file) => (
        <div key={file.path}>
          <span>{file.path}</span>
          <small>
            +{file.added} −{file.removed}
          </small>
        </div>
      ))}
      {data.files.length > 8 && <div>…</div>}
    </div>
  );
  return (
    <Tooltip content={detail} theme={snapshot.theme?.mode ?? "light"}>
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
            ? `${data.files.length} 个文件已改动`
            : `${data.files.length} files changed`}
        </span>
        <span className="added">+{data.added ?? 0}</span>
        <span className="removed">−{data.removed ?? 0}</span>
      </Button>
    </Tooltip>
  );
}
