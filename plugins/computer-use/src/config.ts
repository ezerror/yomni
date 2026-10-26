import type { PluginConfigValues } from "@anypal/plugin-sdk";

export function configuration(values: PluginConfigValues = {}) {
  const timeout = Number(values.timeoutSeconds ?? 30);
  return {
    driverPath: String(values.driverPath ?? "").trim(),
    allowForeground: values.allowForeground === true,
    allowDesktop: values.allowDesktop === true,
    allowClipboard: values.allowClipboard === true,
    timeoutMs: Math.max(5, Math.min(120, Number.isFinite(timeout) ? timeout : 30)) * 1000,
  };
}
export type Configuration = ReturnType<typeof configuration>;
