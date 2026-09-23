import { useId } from "react";

const CONTEXT_PRESETS = [32000, 64000, 128000, 200000, 256000, 500000, 1000000, 2000000];
const OUTPUT_PRESETS = [4096, 8192, 16384, 32768, 65536, 128000, 131072, 262144, 384000];
/** Native editable suggestions preserve numeric validation and keyboard input. */
export function TokenBudgetInput({ value, placeholder, kind, onChange }: {
  value: number | "";
  placeholder: string;
  kind: "context" | "output";
  onChange(value: string): void;
}) {
  const id = useId();
  return <>
    <input type="number" min={kind === "context" ? 16000 : 1} max={2000000} list={id} value={value} placeholder={placeholder} onChange={e => onChange(e.target.value)} />
    <datalist id={id}>{(kind === "context" ? CONTEXT_PRESETS : OUTPUT_PRESETS).map(tokens => <option key={tokens} value={tokens}>{tokens.toLocaleString()} tokens</option>)}</datalist>
  </>;
}
