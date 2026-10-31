import { useTranslation } from "react-i18next";
import type { ModelRuntimeBudget } from "@anypal/contracts";
import { catalogBudget, modelBudgetPreset } from "@anypal/model-catalog";
import { Input } from "@anypal/ui/primitives";
import { ModelCardSection } from "@anypal/ui/model-card";
import { Form } from "@anypal/ui/settings";
import type { ServiceProfileForm } from "./useServiceProfileForm";
import { TokenBudgetInput } from "./TokenBudgetInput";
import { useModelCatalog } from "./useModelCatalog";

export function ModelBudgetFields({
  form,
  model,
  onChange,
}: {
  form: ServiceProfileForm;
  model: string;
  onChange(value: ServiceProfileForm["modelBudgets"]): void;
}) {
  const { t } = useTranslation("core");
  const { catalog } = useModelCatalog();
  const published = catalogBudget(
    catalog?.models ?? [],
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
  return (
    <div
      className="model-budget-fields"
      role="group"
      aria-label={t("settings.modelBudgets")}
    >
      <Form columns={2}>
        <TokenBudgetInput
          label={t("settings.contextWindowTokens")}
          kind="context"
          value={budget?.contextWindowTokens ?? ""}
          placeholder={String(preset?.contextWindowTokens ?? "")}
          onChange={(value) => update("contextWindowTokens", value)}
        />
        <TokenBudgetInput
          label={t("settings.maxOutputTokens")}
          kind="output"
          value={budget?.maxOutputTokens ?? ""}
          placeholder={String(preset?.maxOutputTokens ?? "")}
          onChange={(value) => update("maxOutputTokens", value)}
        />
      </Form>
      <ModelCardSection title={t("models.inputBudget")}>
        <Input
          label={t("settings.contextInputBudget")}
          type="number"
          min={16000}
          max={2000000}
          value={budget?.contextInputBudget ?? ""}
          placeholder={form.contextInputBudget}
          onChange={(value) => update("contextInputBudget", value)}
        />
      </ModelCardSection>
    </div>
  );
}
