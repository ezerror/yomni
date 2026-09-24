import { Input } from "@modera/ui";

const CONTEXT_PRESETS = [32000, 64000, 128000, 200000, 256000, 500000, 1000000, 2000000];
const OUTPUT_PRESETS = [4096, 8192, 16384, 32768, 65536, 128000, 131072, 262144, 384000];
/** Editable component-library suggestions preserve numeric validation and keyboard input. */
export function TokenBudgetInput({ value, placeholder, kind, onChange }: {
  value: number | "";
  placeholder: string;
  kind: "context" | "output";
  onChange(value: string): void;
}) {
  const label = kind === "context" ? "Context window" : "Maximum output";
  return <Input label={label} hideLabel type="number" min={kind === "context" ? 16000 : 1} max={2000000} value={value} placeholder={placeholder} suggestions={(kind === "context" ? CONTEXT_PRESETS : OUTPUT_PRESETS).map(tokens => ({ value: tokens, label: `${tokens.toLocaleString()} tokens` }))} onChange={onChange} />;
}
