import type { PluginPermission } from "@modera/contracts";

/** Keep legacy workspace permissions while independently migrated plugins use fs.*. */
export const HOST_TOOL_PERMISSIONS: ReadonlySet<PluginPermission> = new Set([
  "fs.read",
  "fs.write",
  "workspace.read",
  "workspace.write",
  "process.spawn",
  "network.fetch",
  "browser.control",
  "storage.read",
  "history.read",
  "storage.write",
  "plugins.manage",
  "runs.delegate",
]);
