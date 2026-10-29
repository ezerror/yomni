import { useKnowledgeText } from "./i18n.ts";
import React from "react";
import { Button, Dialog, Select } from "@anypal/ui";
import type { KnowledgeController } from "./use-knowledge.ts";

export function RetrievalSettings({
  controller: c,
  open,
  onClose,
}: {
  controller: KnowledgeController;
  open: boolean;
  onClose: () => void;
}) {
  const t = useKnowledgeText();
  const { data, working, act, run, setNotice } = c;
  return (
    <Dialog
      className="knowledge-settings-dialog"
      open={open}
      onOpenChange={(value) => {
        if (!value) onClose();
      }}
      title={t("Retrieval settings")}
      description={
        data?.libraries.find((item) => item.id === data.libraryId)?.name ?? ""
      }
      footer={
        <Button size="small" onClick={onClose}>
          {t("Done")}
        </Button>
      }
    >
      {data && (
        <section
          className="knowledge-vector"
          aria-label={t("Retrieval settings")}
        >
          <h3>{t("Search method")}</h3>
          <Select
            label={t("Search mode")}
            value={data.vector.model || "__lexical__"}
            disabled={working || !data.libraryId}
            options={[
              { value: "__lexical__", label: t("Keyword search") },
              ...(data.vector.model &&
              !data.vector.models.some(
                (model) => model.id === data.vector.model,
              )
                ? [
                    {
                      value: data.vector.model,
                      label: t("Selected model unavailable"),
                    },
                  ]
                : []),
              ...data.vector.models.map((model) => ({
                value: model.id,
                label: model.provider + " / " + model.label,
              })),
            ]}
            onValueChange={(value) =>
              void run(async () => {
                await act("setModel", value === "__lexical__" ? "" : value);
              }, t("Cannot switch models. Check the embedding model configuration."))
            }
          />
          <Button
            variant="quiet"
            size="small"
            disabled={working}
            onClick={() =>
              void run(async () => {
                await act("refreshModels");
              }, t("Cannot refresh models. Try again shortly."))
            }
          >
            {t("Refresh models")}
          </Button>
          {!data.vector.models.length && (
            <div className="knowledge-vector-empty">
              <span>{t("No embedding models available")}</span>
              <Button
                variant="quiet"
                size="small"
                onClick={() =>
                  void c.api
                    .openSettings("host-models-embedding")
                    .catch(() =>
                      setNotice(t("Configure an embedding model in Settings.")),
                    )
                }
              >
                {t("Configure")}
              </Button>
            </div>
          )}
          {data.vector.model && (
            <div className="knowledge-vector-status" role="status">
              <span>
                {
                  {
                    pending: t("Queued"),
                    indexing: t("Indexing"),
                    ready: t("Index ready"),
                    failed: t("Index failed"),
                    disabled: t("Disabled"),
                    empty: t("No indexable text"),
                  }[data.vector.status]
                }
              </span>
              {data.vector.status === "failed" && (
                <Button
                  variant="quiet"
                  size="small"
                  onClick={() =>
                    void run(async () => {
                      await act("retryFailed");
                    }, t("Cannot rebuild the index. Check the model connection."))
                  }
                >
                  {t("Retry")}
                </Button>
              )}
            </div>
          )}
          {data.vector.error && <p>{t(data.vector.error)}</p>}
          {data.selected &&
            data.vector.documentStatus[data.selected.id] === "failed" && (
              <Button
                size="small"
                variant="quiet"
                onClick={() =>
                  void run(async () => {
                    await act("retryDocument", data.selected!.id);
                  }, t("Retry failed. Check the model connection and try again."))
                }
              >
                {t("Retry current document")}
              </Button>
            )}
          <h3>{t("Text recognition")}</h3>
          <Select
            label={t("Scan OCR")}
            value={c.ocrMode}
            disabled={working}
            options={[
              { value: "off", label: t("Off") },
              { value: "local", label: t("Local OCR") },
            ]}
            onValueChange={(value) => {
              c.setOcrMode(value);
              try {
                localStorage.setItem("knowledge-ocr", value);
              } catch {}
            }}
          />
          {c.ocrMode === "local" && (
            <p>
              {t(
                "The first use downloads local components. Text recognition runs on this device.",
              )}
            </p>
          )}
        </section>
      )}
    </Dialog>
  );
}
