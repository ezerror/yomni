import { useTranslation } from "react-i18next";
import { Input } from "@yomni/ui/primitives";
import { ModelCard, ModelCardSection } from "@yomni/ui/model-card";
import { ModelCapabilities } from "@yomni/ui/model-capabilities";
import type { CatalogModel } from "@yomni/contracts";
import { modelInputModalities } from "@yomni/model-catalog";
import { ModelBrandIcon } from "@yomni/ui/model-brand-icon";
import { HarnessField } from "./HarnessField";
import { ModelBudgetFields } from "./ModelBudgetFields";
import { ModelConfigurationFields } from "./ModelConfigurationFields";
import type { useServiceProfileForm } from "./useServiceProfileForm";

interface Props {
  id: string;
  catalogSupportsImages?: boolean | undefined;
  catalogModel?: CatalogModel | undefined;
  editor: ReturnType<typeof useServiceProfileForm>;
  enabled: boolean;
  expanded: boolean;
  onToggle(enabled: boolean): void;
  onExpand(): void;
  onRemove(): void;
  onConfigure?: (() => void) | undefined;
}

export function ServiceModelRow({
  id,
  catalogSupportsImages,
  catalogModel,
  editor,
  enabled,
  expanded,
  onToggle,
  onExpand,
  onRemove,
  onConfigure,
}: Props) {
  const { t, i18n } = useTranslation("core");
  const { form, update } = editor;
  const configuration = form.modelConfigurations[id];
  const zh = i18n.language.startsWith("zh");
  // Custom endpoints never resolve through the model catalog, so the image
  // capability stays "auto (unknown)" until the user decides. Surface that
  // state on the collapsed row: otherwise image attachments are rejected at
  // send time with no visible hint about where to change it.
  const vision = (() => {
    const override = configuration?.supportsImages;
    if (override !== undefined)
      return zh
        ? override
          ? "支持"
          : "不支持"
        : override
          ? "supported"
          : "unsupported";
    if (catalogSupportsImages === undefined)
      return zh ? "自动（目录未知）" : "auto (catalog unknown)";
    if (catalogSupportsImages) return zh ? "自动（支持）" : "auto (supported)";
    return zh ? "自动（不支持）" : "auto (unsupported)";
  })();
  const subtitle = [
    configuration?.alias ? id : undefined,
    form.purpose === "chat"
      ? `${zh ? "图像输入：" : "image input: "}${vision}`
      : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <ModelCard
      id={id}
      density="compact"
      disabled={editor.busy}
      title={configuration?.alias || id}
      subtitle={subtitle}
      icon={<ModelBrandIcon model={id} size={20} />}
      badges={
        form.purpose === "chat" ? (
          <ModelCapabilities
            compact
            input={modelInputModalities(
              catalogModel,
              configuration?.supportsImages,
            )}
            reasoning={
              catalogModel?.reasoning ??
              configuration?.reasoningEfforts?.some((e) => e !== "none")
            }
            tools={catalogModel?.tools}
            contextWindow={
              form.modelBudgets[id]?.contextWindowTokens ??
              catalogModel?.contextWindow
            }
          />
        ) : undefined
      }
      expanded={onConfigure ? false : expanded}
      {...(onConfigure ? { onConfigure } : {})}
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
        {form.purpose === "embedding" ? (
          <Input
            label={t("models.alias")}
            value={configuration?.alias ?? ""}
            maxLength={100}
            onChange={(alias) =>
              update("modelConfigurations", {
                ...form.modelConfigurations,
                [id]: { ...configuration, alias },
              })
            }
          />
        ) : (
          <ModelConfigurationFields
            value={configuration ?? {}}
            catalogSupportsImages={catalogSupportsImages}
            catalogModel={catalogModel}
            onChange={(value) =>
              update("modelConfigurations", {
                ...form.modelConfigurations,
                [id]: value,
              })
            }
          />
        )}
        {form.purpose === "chat" && (
          <HarnessField
            inherit
            options={editor.harnesses}
            value={configuration?.defaultHarness ?? ""}
            onChange={(harness) => {
              const { defaultHarness: _default, ...rest } = configuration ?? {};
              update("modelConfigurations", {
                ...form.modelConfigurations,
                [id]: harness ? { ...rest, defaultHarness: harness } : rest,
              });
            }}
          />
        )}
      </ModelCardSection>
      {form.purpose === "chat" && (
        <ModelCardSection title={t("settings.modelBudgets")}>
          <ModelBudgetFields
            form={form}
            model={id}
            onChange={(value) => update("modelBudgets", value)}
          />
        </ModelCardSection>
      )}
    </ModelCard>
  );
}
