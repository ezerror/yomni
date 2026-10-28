import React from "react";
import { IndexingSummary } from "@anypal/ui";
import type { KnowledgeController } from "./use-knowledge.ts";

export function KnowledgeIndexSummary({
  controller: c,
  onSettings,
}: {
  controller: KnowledgeController;
  onSettings(): void;
}) {
  const data = c.data;
  if (!data?.libraryId) return null;
  const vector = data.vector;
  const selectedModel = vector.models.find(
    (model) => model.id === vector.model,
  );
  const active = vector.summary.activeDocument;
  const progress = active ? vector.documents[active] : undefined;
  const current =
    active && progress
      ? {
          name:
            data.documents.find((doc) => doc.id === active)?.title ??
            "正在处理文档",
          completedChunks: progress.completedChunks,
          totalChunks: progress.totalChunks,
          stage: progress.stage,
        }
      : undefined;
  const retry = (id: string) =>
    void c.run(async () => {
      await c.act("retryDocument", id);
    }, "重试失败，请检查模型连接。");
  return (
    <IndexingSummary
      status={
        vector.model && !vector.modelAvailable
          ? "unavailable"
          : !vector.summary.total && vector.model
            ? "empty"
            : vector.status
      }
      modelLabel={
        selectedModel
          ? selectedModel.provider + " / " + selectedModel.label
          : vector.model
            ? "已选模型不可用"
            : "未启用向量模型"
      }
      error={vector.error}
      total={vector.summary.total}
      counts={vector.summary.counts}
      completedChunks={vector.summary.completedChunks}
      totalChunks={vector.summary.totalChunks}
      current={current}
      failures={Object.entries(vector.documents)
        .filter(([, detail]) => detail.status === "failed")
        .map(([id, detail]) => ({
          id,
          name: data.documents.find((doc) => doc.id === id)?.title ?? "文档",
          error: detail.error ?? "请检查模型连接后重试。",
        }))}
      disabled={c.working}
      onRetry={retry}
      onRetryFailed={() =>
        void c.run(async () => {
          await c.act("retryFailed");
        }, "重试失败，请检查模型连接。")
      }
      onSettings={onSettings}
    />
  );
}
