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
}: {
  label: string;
  value: ToolLoadingValue;
  onChange(value: ToolLoadingValue): void;
  disabled?: boolean;
}) {
  const zh = useUi().locale.startsWith("zh");
  return (
    <Select
      label={label}
      className="yomni-tool-loading-select"
      value={value}
      width="compact"
      disabled={disabled}
      onValueChange={(next) => onChange(next as ToolLoadingValue)}
      options={[
        { value: "off", label: zh ? "关闭" : "Off" },
        {
          value: "resident",
          label: zh ? "常驻" : "Resident",
        },
        { value: "on-demand", label: zh ? "按需" : "On demand" },
      ]}
    />
  );
}
