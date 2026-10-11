import { useTranslation } from "react-i18next";
import type { ModelConfiguration } from "@modera/contracts";
import { REASONING_EFFORTS } from "@modera/model-catalog";
import { Input, Select } from "@modera/ui";
import { ReasoningEffortControl } from "@modera/ui/agent";

export function ModelConfigurationFields({
  value,
  catalogSupportsImages,
  onChange,
}: {
  value: ModelConfiguration;
  catalogSupportsImages?: boolean | undefined;
  onChange(value: ModelConfiguration): void;
}) {
  const { t, i18n } = useTranslation("core");
  const label = (zh: string, en: string) =>
    i18n.language.startsWith("zh") ? zh : en;
  const levels = value.reasoningEfforts ?? REASONING_EFFORTS;
  return (
    <div className="model-detail-fields">
      <Input
        label={t("models.alias")}
        value={value.alias ?? ""}
        maxLength={100}
        onChange={(alias) => onChange({ ...value, alias })}
      />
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
      <section className="model-parameter-section">
        <h4 className="model-fields-title">{t("models.reasoningLevels")}</h4>
        <ReasoningEffortControl
          levels={levels}
          onChange={(reasoningEfforts) =>
            onChange({ ...value, reasoningEfforts })
          }
        />
      </section>
    </div>
  );
}
