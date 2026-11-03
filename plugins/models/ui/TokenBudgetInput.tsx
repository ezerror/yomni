import { Input } from "@anypal/ui/primitives";

const CONTEXT_PRESETS = [
  32000, 64000, 128000, 200000, 256000, 500000, 1000000, 2000000,
];
const OUTPUT_PRESETS = [
  4096, 8192, 16384, 32768, 65536, 128000, 131072, 262144, 384000,
];
/** Editable component-library suggestions preserve numeric validation and keyboard input. */
export function TokenBudgetInput({
  label,
  value,
  placeholder,
  kind,
  onChange,
}: {
  label: string;
  value: number | "";
  placeholder: string;
  kind: "context" | "output";
  onChange(value: string): void;
}) {
  return (
    <Input
      label={label}
      type="number"
      min={kind === "context" ? 16000 : 1}
      max={2000000}
      value={value}
      placeholder={placeholder}
      suggestions={(kind === "context" ? CONTEXT_PRESETS : OUTPUT_PRESETS).map(
        (tokens) => ({
          value: tokens,
          label: `${tokens.toLocaleString()} tokens`,
        }),
      )}
      onChange={onChange}
    />
  );
}
