import type { PluginInstallationRuntime } from "../modera-app/core/apps/desktop/src/main/plugins/packages/offline-installation";
export const packageRoot: string;
export function inventoryRuntime(
  lock: { plugins: PluginInstallationRuntime[] },
  ids?: readonly string[],
): PluginInstallationRuntime;
export function prepareBundledPlugins(
  ids?: readonly string[],
  cache?: string,
): Promise<string>;
export function packageApi(): Promise<
  typeof import("../modera-app/core/apps/desktop/src/main/plugins/bundled-plugin-packages")
>;
