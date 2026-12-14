import type { LocalEmbeddingsClient } from "@yomni/plugin-sdk/local-embeddings";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ModelGlyph } from "@yomni/ui/model-controls";
import { Search, Download, Check } from "@yomni/ui/icons";
import { Button, Input, IconButton, Switch } from "@yomni/ui/primitives";
import { DialogNotice } from "@yomni/ui/dialog";
import { Tooltip } from "@yomni/ui/tooltip";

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
  const zh = i18n.language.startsWith("zh");
  return (
    <section
      className="service-model-section local-embedding-models"
      aria-label={t("embeddingModels.localModels")}
    >
      <header className="service-section-heading">
        <h3>
          {t("embeddingModels.models")} <small>{visible.length}</small>
        </h3>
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
      <div className="local-vector-list">
        <div className="local-vector-row local-vector-labels">
          <span>{zh ? "名称" : "Name"}</span>
          <span>{zh ? "维度" : "Dimensions"}</span>
          <span>{zh ? "大小" : "Size"}</span>
          <span>{zh ? "本地" : "Local"}</span>
        </div>
        {visible.map((model) => {
          const label = t("embeddingModels.download", { model: model.id }),
            status = t(
              model.installing
                ? "embeddingModels.downloading"
                : model.installed
                  ? "embeddingModels.downloaded"
                  : "embeddingModels.notDownloaded",
            );
          const pending = busy.includes(model.id);
          return (
            <div className="local-vector-row" key={model.id}>
              <Tooltip content={model.id}>
                <span>
                  <ModelGlyph i={0} local />
                  <strong>{model.id}</strong>
                </span>
              </Tooltip>
              <span>{model.dimension ?? "—"}</span>
              <span>{sizeLabel(model) || "—"}</span>
              <div>
                {model.installed ? (
                  <Tooltip content={status}>
                    <span className="local-installed" aria-label={status}>
                      <Check size={15} />
                    </span>
                  </Tooltip>
                ) : (
                  <Tooltip content={model.installing ? status : label}>
                    <IconButton
                      size="small"
                      variant="quiet"
                      aria-label={label}
                      loading={model.installing || pending}
                      disabled={model.installing || pending}
                      onClick={() => onInstall(model.id)}
                    >
                      {!model.installing && !pending && <Download size={14} />}
                    </IconButton>
                  </Tooltip>
                )}
                <Switch
                  checked={model.enabled}
                  disabled={pending || !model.installed || model.installing}
                  label={model.id}
                  onCheckedChange={(enabled) => onToggle(model.id, enabled)}
                />
              </div>
            </div>
          );
        })}
        {!visible.length && (
          <div className="service-empty">
            {!loading && <p>{t("models.noCandidates")}</p>}
          </div>
        )}
      </div>
    </section>
  );
}
