import type { PluginPermission } from "@anypal/contracts";

/** Permissions admitted by the Agent tool boundary; resource scope is checked at use. */
export const HOST_TOOL_PERMISSIONS: ReadonlySet<PluginPermission> = new Set([
  "pal.fs.read",
  "pal.fs.write",
  "pal.models.generate",
  "pal.process.spawn",
  "pal.network.fetch",
  "pal.browser.control",
  "pal.storage.read",
  "pal.history.read",
  "pal.storage.write",
  "pal.plugins.manage",
  "pal.runs.delegate",
  "pal.runs.schedule",
  "pal.app-assistants.read",
  "pal.app-assistants.write",
]);
