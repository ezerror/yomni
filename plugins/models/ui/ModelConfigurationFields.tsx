import { ModelOptionGroup } from "@yomni/ui/model-card";
import { useTranslation } from "react-i18next";
import type { CatalogModel, ModelConfiguration } from "@yomni/contracts";
import { REASONING_EFFORTS, catalogEfforts } from "@yomni/model-catalog";
import { Button, Input, Select } from "@yomni/ui/primitives";
import { ReasoningEffortControl } from "@yomni/ui/agent";

export function ModelConfigurationFields({
  detail = false,
  value,
  catalogSupportsImages,
  catalogModel,
  onChange,
}: {
  detail?: boolean;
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
      <Input
        label={t(detail ? "models.detailAlias" : "models.alias")}
        value={value.alias ?? ""}
        maxLength={100}
        onChange={(alias) => onChange({ ...value, alias })}
      />
      <div className="model-image-control">
        {detail && (
          <h4 className="model-fields-title">
            {label("图像输入", "Image input")}
          </h4>
        )}
        <Select
          label={label("图像输入", "Image input")}
          value={
            value.supportsImages === undefined
              ? "auto"
              : value.supportsImages
                ? "yes"
                : "no"
          }
          onValueChange={(choice) => {
            const next = { ...value };
            delete next.supportsImages;
            onChange(
              choice === "auto"
                ? next
                : { ...next, supportsImages: choice === "yes" },
            );
          }}
          options={[
            {
              value: "auto",
              label: label(
                `自动（模型目录：${catalogSupportsImages === undefined ? "未知" : catalogSupportsImages ? "支持" : "不支持"}）`,
                `Auto (catalog: ${catalogSupportsImages === undefined ? "unknown" : catalogSupportsImages ? "supported" : "unsupported"})`,
              ),
            },
            { value: "yes", label: label("支持视觉", "Supports images") },
            { value: "no", label: label("不支持视觉", "No image input") },
          ]}
        />
      </div>
      <section className="model-parameter-section">
        {!detail && (
          <>
            <h4 className="model-fields-title">
              {t("models.reasoningLevels")}
            </h4>
            <ReasoningEffortControl
              levels={levels}
              options={known}
              readOnly={known !== undefined}
              onChange={(reasoningEfforts) =>
                onChange({
                  ...value,
                  reasoningEfforts,
                  defaultReasoningEffort:
                    value.defaultReasoningEffort &&
                    reasoningEfforts.includes(value.defaultReasoningEffort)
                      ? value.defaultReasoningEffort
                      : reasoningEfforts[0]!,
                })
              }
            />
          </>
        )}
        {detail ? (
          <div className="model-default-reasoning">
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
              onChange={(level) =>
                onChange({
                  ...value,
                  defaultReasoningEffort: level as NonNullable<
                    ModelConfiguration["defaultReasoningEffort"]
                  >,
                })
              }
            />
          </div>
        ) : (
          <Select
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
        )}
        {detail && known === undefined && (
          <details className="model-detail-disclosure">
            <summary>{t("models.reasoningLevels")}</summary>
            <div
              className="yomni-model-option-grid"
              role="group"
              aria-label={t("models.reasoningLevels")}
            >
              {REASONING_EFFORTS.map((level) => (
                <Button
                  key={level}
                  size="small"
                  variant="quiet"
                  aria-pressed={levels.includes(level)}
                  disabled={levels.length === 1 && levels.includes(level)}
                  onClick={() => {
                    const next = levels.includes(level)
                      ? levels.filter((item) => item !== level)
                      : REASONING_EFFORTS.filter(
                          (item) => item === level || levels.includes(item),
                        );
                    onChange({
                      ...value,
                      reasoningEfforts: next,
                      defaultReasoningEffort:
                        defaultLevel && next.includes(defaultLevel)
                          ? defaultLevel
                          : next[0]!,
                    });
                  }}
                >
                  {t(`model.reasoning.${level}`)}
                </Button>
              ))}
            </div>
          </details>
        )}
      </section>
    </div>
  );
}
