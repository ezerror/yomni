import { useKnowledgeText } from "./i18n.ts";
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
  const t = useKnowledgeText();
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
            t("Processing document"),
          completedChunks: progress.completedChunks,
          totalChunks: progress.totalChunks,
          stage: progress.stage,
        }
      : undefined;
  const retry = (id: string) =>
    void c.run(async () => {
      await c.act("retryDocument", id);
    }, t("Retry failed. Check the model connection and try again."));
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
            ? t("Selected model unavailable")
            : t("Vector model disabled")
      }
      error={vector.error ? t(vector.error) : undefined}
      total={vector.summary.total}
      counts={vector.summary.counts}
      completedChunks={vector.summary.completedChunks}
      totalChunks={vector.summary.totalChunks}
      current={current}
      failures={Object.entries(vector.documents)
        .filter(([, detail]) => detail.status === "failed")
        .map(([id, detail]) => ({
          id,
          name:
            data.documents.find((doc) => doc.id === id)?.title ?? t("Document"),
          error: detail.error
            ? t(detail.error)
            : t("Check the model connection and try again."),
        }))}
      disabled={c.working}
      onRetry={retry}
      onRetryFailed={() =>
        void c.run(async () => {
          await c.act("retryFailed");
        }, t("Retry failed. Check the model connection and try again."))
      }
      onSettings={onSettings}
    />
  );
}
