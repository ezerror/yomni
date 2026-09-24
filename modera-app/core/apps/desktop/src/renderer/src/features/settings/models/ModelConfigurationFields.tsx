import { useTranslation } from "react-i18next";
import type { ModelConfiguration } from "@modera/contracts";
import { REASONING_EFFORTS } from "@modera/model-catalog";
import { Input } from "@modera/ui";
import { ReasoningEffortControl } from "@modera/ui/agent";

export function ModelConfigurationFields({
  value,
  onChange,
}: {
  value: ModelConfiguration;
  onChange(value: ModelConfiguration): void;
}) {
  const { t } = useTranslation("core");
  const levels = value.reasoningEfforts ?? REASONING_EFFORTS;
  return (
    <div className="model-detail-fields">
      <Input label={t("models.alias")} value={value.alias ?? ""} maxLength={100} onChange={(alias) => onChange({ ...value, alias })} />
      <section className="model-parameter-section">
        <h4 className="model-fields-title">{t("models.reasoningLevels")}</h4>
        <ReasoningEffortControl levels={levels} onChange={reasoningEfforts => onChange({ ...value, reasoningEfforts })} />
      </section>
    </div>
  );
}
