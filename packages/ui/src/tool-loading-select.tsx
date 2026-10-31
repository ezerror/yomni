"use client";
import { Select } from "./primitives.js";
import { useUi } from "./provider.js";

export type ToolLoadingValue = "off" | "resident" | "on-demand";

/** Shared by host and standalone tool catalogs; consumes the enclosing locale and portal. */
export function ToolLoadingSelect({
  label,
  value,
  onChange,
  disabled,
  residentCount = 0,
  residentLimit = 32,
}: {
  label: string;
  value: ToolLoadingValue;
  onChange(value: ToolLoadingValue): void;
  disabled?: boolean;
  residentCount?: number | undefined;
  residentLimit?: number | undefined;
}) {
  const zh = useUi().locale.startsWith("zh");
  const full = value !== "resident" && residentCount >= residentLimit;
  return (
    <Select
      label={label}
      className="mu-tool-loading-select"
      value={value}
      width="compact"
      disabled={disabled}
      onValueChange={(next) => onChange(next as ToolLoadingValue)}
      options={[
        { value: "off", label: zh ? "关闭" : "Off" },
        {
          value: "resident",
          label: full
            ? zh
              ? `常驻（上限 ${residentLimit} 项）`
              : `Resident (${residentLimit} max)`
            : zh
              ? "常驻"
              : "Resident",
          disabled: full,
        },
        { value: "on-demand", label: zh ? "按需" : "On demand" },
      ]}
    />
  );
}
