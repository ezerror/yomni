import { useTranslation } from "react-i18next";
import { ModelCard, ModelCardSection } from "@modera/ui";
import { ModelBrandIcon } from "../../../components/ModelBrandIcon";
import { ModelBudgetFields } from "./ModelBudgetFields";
import { ModelConfigurationFields } from "./ModelConfigurationFields";
import type { useServiceProfileForm } from "./useServiceProfileForm";

interface Props {
  id: string;
  catalogSupportsImages?: boolean | undefined;
  editor: ReturnType<typeof useServiceProfileForm>;
  enabled: boolean;
  expanded: boolean;
  onToggle(enabled: boolean): void;
  onExpand(): void;
  onRemove(): void;
}

export function ServiceModelRow({
  id,
  catalogSupportsImages,
  editor,
  enabled,
  expanded,
  onToggle,
  onExpand,
  onRemove,
}: Props) {
  const { t } = useTranslation("core");
  const { form, update } = editor;
  const configuration = form.modelConfigurations[id];
  return (
    <ModelCard
      id={id}
      title={configuration?.alias || id}
      {...(configuration?.alias ? { subtitle: id } : {})}
      icon={<ModelBrandIcon model={id} size={20} />}
      expanded={expanded}
      onExpandedChange={onExpand}
      enabled={enabled}
      onEnabledChange={onToggle}
      onReset={() => {
        const configurations = { ...form.modelConfigurations };
        const budgets = { ...form.modelBudgets };
        delete configurations[id];
        delete budgets[id];
        update("modelConfigurations", configurations);
        update("modelBudgets", budgets);
      }}
      onTest={() => void editor.test(id)}
      onRemove={onRemove}
      labels={{
        reset: t("models.resetOverrides"),
        test: t("models.test"),
        remove: t("models.remove", { model: id }),
        enabled: id,
      }}
    >
      <ModelCardSection title={t("models.basicSettings")}>
        <ModelConfigurationFields
          value={configuration ?? {}}
          catalogSupportsImages={catalogSupportsImages}
          onChange={(value) =>
            update("modelConfigurations", {
              ...form.modelConfigurations,
              [id]: value,
            })
          }
        />
      </ModelCardSection>
      <ModelCardSection title={t("settings.modelBudgets")}>
        <ModelBudgetFields
          form={form}
          model={id}
          onChange={(value) => update("modelBudgets", value)}
        />
      </ModelCardSection>
    </ModelCard>
  );
}
