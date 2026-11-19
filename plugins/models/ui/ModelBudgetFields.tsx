import { useTranslation } from "react-i18next";
import type { ModelRuntimeBudget } from "@yomni/contracts";
import { catalogBudget, modelBudgetPreset } from "@yomni/model-catalog";
import { Input } from "@yomni/ui/primitives";
import { ModelCardSection } from "@yomni/ui/model-card";
import { Form } from "@yomni/ui/settings";
import type { ServiceProfileForm } from "./useServiceProfileForm";
import { TokenBudgetInput } from "./TokenBudgetInput";
import { useModelCatalog } from "./useModelCatalog";

export function ModelBudgetFields({
  compact = false,
  form,
  model,
  onChange,
  catalogModel,
}: {
  compact?: boolean;
  form: ServiceProfileForm;
  model: string;
  onChange(value: ServiceProfileForm["modelBudgets"]): void;
  catalogModel?: import("@yomni/contracts").CatalogModel | undefined;
}) {
  const { t } = useTranslation("core");
  const { catalog } = useModelCatalog();
  const published = catalogBudget(
    catalogModel ? [catalogModel] : (catalog?.models ?? []),
    form.providerId,
    model,
  );
  const preset = published.contextWindowTokens
    ? published
    : modelBudgetPreset(form.baseUrl, model);
  const budget = Object.hasOwn(form.modelBudgets, model)
    ? form.modelBudgets[model]
    : undefined;
  function update(key: keyof ModelRuntimeBudget, value: string) {
    const next = { ...budget };
    if (!value) delete next[key];
    else next[key] = Number(value);
    const all = { ...form.modelBudgets };
    if (Object.keys(next).length)
      Object.defineProperty(all, model, {
        value: next,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    else delete all[model];
    onChange(all);
  }
  const inputBudget = (
    <Input
      label={t("settings.contextInputBudget")}
      type="number"
      min={16000}
      max={2000000}
      value={budget?.contextInputBudget ?? ""}
      placeholder={form.contextInputBudget}
      onChange={(value) => update("contextInputBudget", value)}
    />
  );
  return (
    <div
      className="model-budget-fields"
      role="group"
      aria-label={t("settings.modelBudgets")}
    >
      <Form columns={2}>
        <TokenBudgetInput
          label={t(
            compact ? "models.detailContext" : "settings.contextWindowTokens",
          )}
          kind="context"
          value={budget?.contextWindowTokens ?? ""}
          placeholder={String(preset?.contextWindowTokens ?? "")}
          onChange={(value) => update("contextWindowTokens", value)}
        />
        <TokenBudgetInput
          label={t(
            compact ? "models.detailOutput" : "settings.maxOutputTokens",
          )}
          kind="output"
          value={budget?.maxOutputTokens ?? ""}
          placeholder={String(preset?.maxOutputTokens ?? "")}
          onChange={(value) => update("maxOutputTokens", value)}
        />
      </Form>
      {compact ? (
        <details className="model-detail-disclosure">
          <summary>{t("models.inputBudget")}</summary>
          {inputBudget}
        </details>
      ) : (
        <ModelCardSection title={t("models.inputBudget")}>
          {inputBudget}
        </ModelCardSection>
      )}
    </div>
  );
}
