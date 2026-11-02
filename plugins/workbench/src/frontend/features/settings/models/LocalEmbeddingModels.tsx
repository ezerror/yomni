import type { LocalEmbeddingsClient } from "@anypal/plugin-sdk/local-embeddings";
import { workbenchServices } from "../../../services";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Cpu, Search } from "@anypal/ui/icons";
import { Button, Input } from "@anypal/ui/primitives";
import { DialogNotice } from "@anypal/ui/dialog";
import { ModelCard } from "@anypal/ui/model-card";

export type LocalEmbeddingModel = Awaited<
  ReturnType<LocalEmbeddingsClient["list"]>
>[number] & {
  sizeBytes?: number;
  dimension?: number;
};
export interface LocalEmbeddingControls {
  models: readonly LocalEmbeddingModel[];
  loading: boolean;
  busy: readonly string[];
  error: string;
  onInstall(id: string): void;
  onToggle(id: string, enabled: boolean): void;
}

export function LocalEmbeddingModels({
  models,
  loading,
  busy,
  error,
  onInstall,
  onToggle,
}: LocalEmbeddingControls) {
  const { t, i18n } = useTranslation("core");
  const [query, setQuery] = useState("");
  const [enabledOnly, setEnabledOnly] = useState(false);
  const visible = models.filter(
    (model) =>
      (!enabledOnly || model.enabled) &&
      `${model.id} ${model.label}`
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  const sizeLabel = (model: LocalEmbeddingModel) => {
    if (!model.sizeBytes) return "";
    const gigabytes = model.sizeBytes / 1_000_000_000;
    return new Intl.NumberFormat(i18n.language, {
      style: "unit",
      unit: gigabytes >= 1 ? "gigabyte" : "megabyte",
      maximumFractionDigits: gigabytes >= 1 ? 1 : 0,
    }).format(gigabytes >= 1 ? gigabytes : model.sizeBytes / 1_000_000);
  };
  return (
    <section
      className="service-model-section local-embedding-models"
      aria-label={t("embeddingModels.localModels")}
    >
      <header className="service-section-heading">
        <h3>{t("embeddingModels.models")}</h3>
      </header>
      <div className="service-model-toolbar">
        <Input
          label={t("models.candidates")}
          hideLabel
          leftIcon={<Search size={15} />}
          placeholder={t("models.candidates")}
          value={query}
          onChange={setQuery}
        />
        <Button
          variant={enabledOnly ? "secondary" : "outline"}
          className="service-filter"
          aria-pressed={enabledOnly}
          onClick={() => setEnabledOnly(!enabledOnly)}
        >
          {t("models.enabledModels")}
          <span>{models.filter((model) => model.enabled).length}</span>
        </Button>
      </div>
      {error && <DialogNotice tone="error">{error}</DialogNotice>}
      <div className="service-model-list">
        {visible.map((model) => (
          <ModelCard
            key={model.id}
            id={model.id}
            density="compact"
            title={model.id}
            subtitle={[
              sizeLabel(model),
              model.dimension
                ? t("embeddingModels.dimensions", { count: model.dimension })
                : "",
              t(
                model.installing
                  ? "embeddingModels.downloading"
                  : model.installed
                    ? "embeddingModels.downloaded"
                    : "embeddingModels.notDownloaded",
              ),
            ]
              .filter(Boolean)
              .join(" · ")}
            icon={<Cpu size={18} />}
            enabled={model.enabled}
            onEnabledChange={(enabled) => onToggle(model.id, enabled)}
            disabled={busy.includes(model.id)}
            enableDisabled={!model.installed || model.installing}
            {...(!model.installed
              ? {
                  onDownload: () => onInstall(model.id),
                  downloading: model.installing || busy.includes(model.id),
                }
              : {})}
            labels={{
              download: t("embeddingModels.download", { model: model.id }),
              enabled: model.id,
            }}
          />
        ))}
        {!visible.length && (
          <div className="service-empty">
            <p role={loading ? "status" : undefined}>
              {t(loading ? "embeddingModels.loading" : "models.noCandidates")}
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
