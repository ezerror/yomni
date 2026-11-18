import { useTranslation } from "react-i18next";
import { FormItem } from "@yomni/ui/settings";
import { Select } from "@yomni/ui/primitives";
import type { AgentHarnessOption } from "@yomni/contracts/model-profiles";

export function HarnessField({
  options,
  value,
  onChange,
  inherit = false,
}: {
  options: readonly AgentHarnessOption[];
  value: string;
  onChange(value: string): void;
  inherit?: boolean;
}) {
  const { t } = useTranslation("core");
  return (
    <FormItem label={t("models.defaultHarness")} labelTone="muted">
      <Select
        label={t("models.defaultHarness")}
        value={value || "inherit"}
        options={[
          {
            value: "inherit",
            label: t(
              inherit ? "models.serviceDefault" : "models.systemDefault",
            ),
          },
          ...(value && !options.some((option) => option.id === value)
            ? [{ value, label: t("models.unavailableHarness") }]
            : []),
          ...options.map(({ id, name }) => ({ value: id, label: name })),
        ]}
        onValueChange={(id) => onChange(id === "inherit" ? "" : id)}
      />
    </FormItem>
  );
}
