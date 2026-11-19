import { useTranslation } from "react-i18next";
import type { AgentModel } from "@yomni/contracts";
import { ModelBrandIcon } from "@yomni/ui/model-brand-icon";
import { ModelCapabilities } from "@yomni/ui/model-capabilities";
import { ModelCard } from "@yomni/ui/model-card";
import { ModelListEditor } from "./ModelListEditor";
import { useModelCatalog } from "./useModelCatalog";

export function ConnectionModels({
  models,
  selected,
  manual,
  onChange,
  available,
  onAdd,
  onFetch,
  busy,
  providerId,
}: {
  models: readonly AgentModel[];
  selected: readonly string[];
  manual: boolean;
  available: readonly string[];
  onAdd(id: string): void;
  onChange(models: string[]): void;
  onFetch?: (() => void) | undefined;
  busy: boolean;
  providerId?: string | undefined;
}) {
  const { t } = useTranslation("core");
  const { catalog } = useModelCatalog(true);
  const native = new Map(models.map((model) => [model.id, model]));
  const known = new Map(
    catalog?.models
      .filter((model) => model.providerId === providerId)
      .map((model) => [model.id, model]),
  );
  return (
    <ModelListEditor
      models={selected}
      available={[...available, ...native.keys()]}
      busy={busy}
      onFetch={onFetch}
      onAdd={manual ? onAdd : undefined}
      onChange={onChange}
      searchName={(id) => native.get(id)?.name ?? known.get(id)?.name ?? id}
      row={(id, { enabled, onToggle }) => {
        const model = native.get(id);
        const fact = known.get(id);
        const name = model?.name || fact?.name || id;
        const levels =
          model?.reasoningOptions ??
          model?.reasoningEfforts.map((id) => ({ id, label: id })) ??
          [];
        return (
          <ModelCard
            key={id}
            id={id}
            title={name}
            subtitle={name.toLowerCase() !== id.toLowerCase() ? id : ""}
            density="compact"
            icon={<ModelBrandIcon model={providerId || id} size={17} />}
            enabled={enabled}
            onEnabledChange={onToggle}
            disabled={busy}
            badges={
              <ModelCapabilities
                compact
                fastMode={model?.supportsFastMode}
                reasoningLabels={levels.map((level) =>
                  t("model.reasoning." + level.id, {
                    defaultValue: level.label,
                  }),
                )}
                input={
                  model?.images === undefined
                    ? fact?.input
                    : model.images
                      ? ["text", "image"]
                      : ["text"]
                }
                reasoning={
                  model
                    ? levels.some((option) => option.id !== "none")
                    : fact?.reasoning
                }
                contextWindow={fact?.contextWindow}
                tools={fact?.tools}
              />
            }
          />
        );
      }}
    />
  );
}
