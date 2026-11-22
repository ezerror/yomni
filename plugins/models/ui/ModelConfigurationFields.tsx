import { useTranslation } from "react-i18next";
import type { CatalogModel, ModelConfiguration } from "@yomni/contracts";
import { REASONING_EFFORTS, catalogEfforts } from "@yomni/model-catalog";
import { FormItem } from "@yomni/ui/settings";
import { Input, Select } from "@yomni/ui/primitives";
import { ModelButton as Button } from "@yomni/ui/model-controls";
import { ModelOptionGroup } from "@yomni/ui/model-controls";

export function ModelConfigurationFields({
  value,
  catalogSupportsImages,
  catalogModel,
  onChange,
}: {
  value: ModelConfiguration;
  catalogSupportsImages?: boolean | undefined;
  catalogModel?: CatalogModel | undefined;
  onChange(value: ModelConfiguration): void;
}) {
  const { t, i18n } = useTranslation("core");
  const label = (zh: string, en: string) =>
    i18n.language.startsWith("zh") ? zh : en;
  const known = catalogEfforts(catalogModel);
  const levels = known ?? value.reasoningEfforts ?? REASONING_EFFORTS;
  const supportsImages =
    value.supportsImages ??
    catalogSupportsImages ??
    catalogModel?.input.some(
      (input) => input === "image" || input.startsWith("image/"),
    ) ??
    false;
  const defaultLevel =
    value.defaultReasoningEffort &&
    levels.includes(value.defaultReasoningEffort)
      ? value.defaultReasoningEffort
      : catalogModel?.defaultReasoningEffort &&
          levels.includes(catalogModel.defaultReasoningEffort)
        ? catalogModel.defaultReasoningEffort
        : levels[0];
  return (
    <div className="model-detail-fields">
      <FormItem label={label("显示名称", "Display name")} labelTone="muted">
        <Input
          label={label("显示名称", "Display name")}
          hideLabel
          value={value.alias ?? ""}
          placeholder={catalogModel?.name}
          maxLength={100}
          onChange={(alias) => onChange({ ...value, alias })}
        />
      </FormItem>
      <FormItem
        className="model-image-input"
        label={label("图像输入", "Image input")}
        labelTone="muted"
      >
        <Select
          label={label("图像输入", "Image input")}
          value={supportsImages ? "yes" : "no"}
          onValueChange={(choice) =>
            onChange({ ...value, supportsImages: choice === "yes" })
          }
          options={[
            { value: "yes", label: label("支持", "Supported") },
            { value: "no", label: label("不支持", "Not supported") },
          ]}
        />
      </FormItem>
      <section className="model-parameter-section">
        {known === undefined && (
          <details className="model-supported-levels">
            <summary>{t("models.reasoningLevels")}</summary>
            <div
              className="model-reasoning-levels"
              role="group"
              aria-label={t("models.reasoningLevels")}
            >
              {(known ?? REASONING_EFFORTS).map((level) => (
                <Button
                  key={level}
                  variant="outline"
                  size="small"
                  aria-pressed={levels.includes(level)}
                  disabled={
                    known !== undefined ||
                    (levels.includes(level) && levels.length === 1)
                  }
                  onClick={() => {
                    const reasoningEfforts = levels.includes(level)
                      ? levels.filter((item) => item !== level)
                      : [...levels, level];
                    onChange({
                      ...value,
                      reasoningEfforts,
                      defaultReasoningEffort: reasoningEfforts.includes(
                        defaultLevel!,
                      )
                        ? defaultLevel!
                        : reasoningEfforts[0]!,
                    });
                  }}
                >
                  {t(`model.reasoning.${level}`)}
                </Button>
              ))}
            </div>
          </details>
        )}
        <h4 className="model-fields-title">
          {label("默认思考强度", "Default reasoning effort")}
        </h4>
        <ModelOptionGroup
          label={label("默认思考强度", "Default reasoning effort")}
          value={defaultLevel ?? "none"}
          options={levels.map((level) => ({
            value: level,
            label: t(`model.reasoning.${level}`),
          }))}
          onValueChange={(level) =>
            onChange({
              ...value,
              defaultReasoningEffort: level as NonNullable<
                ModelConfiguration["defaultReasoningEffort"]
              >,
            })
          }
        />
      </section>
    </div>
  );
}
