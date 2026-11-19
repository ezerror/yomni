import { MODEL_PROVIDER_PRESETS } from "@yomni/model-catalog";
import { supplierBrandId } from "./supplier-directory";
import { useTranslation } from "react-i18next";
import { Button, Input, Switch } from "@yomni/ui/primitives";
import {
  ModelCardSection,
  ModelDetailLayout,
  ModelFact,
} from "@yomni/ui/model-card";
import { HarnessField } from "./HarnessField";
import { ModelConfigurationFields } from "./ModelConfigurationFields";
import { ModelBudgetFields } from "./ModelBudgetFields";
import { useModelCatalog } from "./useModelCatalog";
import {
  selectedModelIds,
  type useServiceProfileForm,
} from "./useServiceProfileForm";

export function ServiceModelDetail({
  id,
  editor,
  catalogModel,
  showProtocol = true,
}: {
  id: string;
  editor: Pick<
    ReturnType<typeof useServiceProfileForm>,
    "form" | "update" | "harnesses"
  >;
  catalogModel?: import("@yomni/contracts").CatalogModel | undefined;
  showProtocol?: boolean;
}) {
  const { t, i18n } = useTranslation("core");
  const { form, update } = editor;
  const { catalog } = useModelCatalog();
  const reference = catalog?.models.find(
    (item) => item.providerId === form.providerId && item.id === id,
  );
  const model = catalogModel ? { ...reference, ...catalogModel } : reference;
  const configuration = form.modelConfigurations[id] ?? {};
  const selected = selectedModelIds(form.models);
  const capability = (value: boolean | undefined) =>
    t(
      value === undefined
        ? "models.unknown"
        : value
          ? "models.supported"
          : "models.unsupported",
    );
  const count = (value: number | undefined) =>
    value === undefined
      ? t("models.unknown")
      : value.toLocaleString(i18n.language);
  return (
    <ModelDetailLayout
      controls={
        <>
          {form.purpose === "chat" && (
            <ModelCardSection title="">
              <HarnessField
                inherit
                options={editor.harnesses}
                value={configuration.defaultHarness ?? ""}
                onChange={(harness) => {
                  const { defaultHarness: _, ...rest } = configuration;
                  update("modelConfigurations", {
                    ...form.modelConfigurations,
                    [id]: harness ? { ...rest, defaultHarness: harness } : rest,
                  });
                }}
              />
            </ModelCardSection>
          )}
          <ModelCardSection title="">
            {form.purpose === "chat" ? (
              <ModelConfigurationFields
                detail
                value={configuration}
                catalogModel={model}
                catalogSupportsImages={model?.input.includes("image")}
                onChange={(value) =>
                  update("modelConfigurations", {
                    ...form.modelConfigurations,
                    [id]: value,
                  })
                }
              />
            ) : (
              <Input
                label={t("models.alias")}
                value={configuration.alias ?? ""}
                maxLength={100}
                onChange={(alias) =>
                  update("modelConfigurations", {
                    ...form.modelConfigurations,
                    [id]: { ...configuration, alias },
                  })
                }
              />
            )}
          </ModelCardSection>
          {form.purpose === "chat" && (
            <ModelCardSection title={t("settings.modelBudgets")}>
              <ModelBudgetFields
                compact
                form={form}
                model={id}
                catalogModel={model}
                onChange={(value) => update("modelBudgets", value)}
              />
            </ModelCardSection>
          )}
        </>
      }
      facts={
        <>
          <ModelCardSection title={t("models.catalogCapabilities")}>
            <dl>
              <ModelFact label={t("models.imageInput")}>
                {capability(model?.input.includes("image"))}
              </ModelFact>
              <ModelFact label={t("models.reasoningCapability")}>
                {capability(model?.reasoning)}
              </ModelFact>
              <ModelFact label={t("models.toolCapability")}>
                {capability(model?.tools)}
              </ModelFact>
            </dl>
          </ModelCardSection>
          <ModelCardSection title={t("models.publishedLimits")}>
            <dl>
              <ModelFact label={t("models.detailContext")}>
                {count(model?.contextWindow)}
              </ModelFact>
              <ModelFact label={t("models.detailOutput")}>
                {count(model?.maxOutputTokens)}
              </ModelFact>
            </dl>
          </ModelCardSection>
          <ModelCardSection title={t("models.modelInformation")}>
            <dl>
              <ModelFact label={t("models.detailId")}>{id}</ModelFact>
              <ModelFact label={t("models.provider")}>
                {MODEL_PROVIDER_PRESETS.find(
                  (p) => p.id === supplierBrandId(form.providerId),
                )?.name ||
                  model?.providerName ||
                  form.providerId}
              </ModelFact>
              {showProtocol && (
                <ModelFact label={t("models.protocol")}>
                  {form.protocol}
                </ModelFact>
              )}
            </dl>
          </ModelCardSection>
          <div className="model-detail-actions">
            <div className="model-detail-enabled">
              <span>{t("models.modelEnabled")}</span>
              <Switch
                label={t("models.modelEnabled")}
                checked={selected.includes(id)}
                onCheckedChange={(enabled) =>
                  update(
                    "models",
                    (enabled
                      ? [...selected, id]
                      : selected.filter((item) => item !== id)
                    ).join("\n"),
                  )
                }
              />
            </div>
            <Button
              variant="outline"
              size="small"
              onClick={() => {
                const configurations = { ...form.modelConfigurations };
                const budgets = { ...form.modelBudgets };
                delete configurations[id];
                delete budgets[id];
                update("modelConfigurations", configurations);
                update("modelBudgets", budgets);
              }}
            >
              {t("models.resetOverrides")}
            </Button>
          </div>
        </>
      }
    />
  );
}
