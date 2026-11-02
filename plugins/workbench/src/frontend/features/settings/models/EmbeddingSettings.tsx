import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Cpu, Search } from "@anypal/ui/icons";
import { Input } from "@anypal/ui/primitives";
import { ModelServiceCard } from "@anypal/ui/model-service-card";
import type { ModelProfile } from "@anypal/contracts";
import { ServiceProfileCard } from "./ServiceProfileCard";
import type { LocalEmbeddingModel } from "./LocalEmbeddingModels";

export function EmbeddingSettings({
  models,
  loading,
  profiles,
  busy,
  onEditLocal,
  onEdit,
  onToggle,
  onCopy,
  onDelete,
}: {
  models: readonly LocalEmbeddingModel[];
  loading: boolean;
  profiles: readonly ModelProfile[];
  busy: boolean;
  onEditLocal(): void;
  onEdit(profile: ModelProfile): void;
  onToggle(profile: ModelProfile): void;
  onCopy(profile: ModelProfile): void;
  onDelete(profile: ModelProfile): void;
}) {
  const { t } = useTranslation("core");
  const [query, setQuery] = useState("");
  const match = (value: string) =>
    value.toLowerCase().includes(query.trim().toLowerCase());
  const visible = profiles.filter((profile) =>
    match(
      [
        profile.name,
        profile.baseUrl,
        ...profile.models,
        ...Object.values(profile.modelConfigurations ?? {}).map(
          (item) => item.alias ?? "",
        ),
      ].join(" "),
    ),
  );
  const localVisible = match(
    [
      t("embeddingModels.onnx"),
      ...models.map((model) => `${model.id} ${model.label}`),
    ].join(" "),
  );
  const installed = models.filter((model) => model.installed);
  const enabled = models.filter((model) => model.enabled);
  return (
    <div className="embedding-settings">
      <div className="api-list-toolbar">
        <Input
          label={t("api.search")}
          hideLabel
          leftIcon={<Search size={16} />}
          placeholder={t("api.search")}
          value={query}
          onChange={setQuery}
        />
        <span className="muted">
          {t("api.count", {
            count: profiles.length + 1,
            enabled:
              profiles.filter((profile) => profile.enabled).length +
              (enabled.length ? 1 : 0),
          })}
        </span>
      </div>
      <div className="api-profile-list">
        {localVisible && (
          <ModelServiceCard
            title={t("embeddingModels.onnx")}
            description={
              loading
                ? t("embeddingModels.loading")
                : t("embeddingModels.localSummary", {
                    count: installed.length,
                    enabled: enabled.length,
                  })
            }
            icon={<Cpu size={22} />}
            disabled={busy}
            onEdit={onEditLocal}
            labels={{
              edit: t("embeddingModels.editService", {
                name: t("embeddingModels.onnx"),
              }),
            }}
          />
        )}
        {visible.map((profile) => (
          <ServiceProfileCard
            key={profile.id}
            profile={profile}
            busy={busy}
            onEdit={() => onEdit(profile)}
            onCopy={() => onCopy(profile)}
            onDelete={() => onDelete(profile)}
            onToggle={() => onToggle(profile)}
          />
        ))}
        {!localVisible && !visible.length && (
          <div className="api-empty">{t("api.noResults")}</div>
        )}
      </div>
    </div>
  );
}
