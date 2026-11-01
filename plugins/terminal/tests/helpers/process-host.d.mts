import type { DesktopPluginContext } from "@anypal/plugin-sdk/desktop";
export function processHost(
  scope: (projectId?: string) => AbortSignal,
  createPty?: (input: any) => any,
): Pick<DesktopPluginContext, "command" | "processPort">;
