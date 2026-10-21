import type { PluginManifest } from "./plugins";
import { PUBLIC_COMMAND_DEFINITIONS } from "./public-commands";
import { FRONTEND_COMMAND_DEFINITIONS } from "./frontend-commands";
/** Versions belong to individual contracts, not to the plugin release date. */
export const HOST_CAPABILITIES: Readonly<Record<string, number>> = {
  ...Object.fromEntries(
    FRONTEND_COMMAND_DEFINITIONS.map((definition) => [definition.id, 1]),
  ),
  ...Object.fromEntries(
    PUBLIC_COMMAND_DEFINITIONS.map((definition) => [definition.id, 1]),
  ),
  "pal.plugin.tools.workspaceEffects": 1,
  "pal.plugin.promptSections": 1,
  "pal.plugin.providers.approval": 1,
  "pal.plugin.browser.navigation": 1,
  "pal.frontend.webPreview.tabs": 2,
  "pal.frontend.webPreview.contextMenu": 2,
  "pal.frontend.webPreview.pageTools": 1,
  "pal.command.settings": 1,
  "pal.command.accountMenu": 1,
  "pal.plugin.process.commands": 2,
  "pal.plugin.runChanges.commands": 1,
  "pal.context.command": 1,
  "pal.context.processPort": 1,
  "pal.context.notification": 1,
  "pal.toast.show": 1,
  "pal.message.show": 1,
  "pal.dialog.alert": 1,
  "pal.dialog.confirm": 1,
  "pal.dialog.prompt": 1,
  "pal.picker.directory": 1,
  "pal.picker.files": 1,
  "pal.notification.publish": 1,
  "pal.notification.update": 1,
  "pal.tasks.submit": 1,
  "pal.tasks.list": 1,
  "pal.tasks.get": 1,
  "pal.interactions": 1,
  "pal.tasks": 1,
  "pal.context.public": 1,
  "pal.frontend.toast": 1,
  "pal.frontend.message": 1,
  "pal.frontend.dialog": 1,
  "pal.frontend.picker": 1,
  "pal.frontend.tasks": 1,
  "pal.frontend.notification": 1,
  "pal.extension.ui.panel": 1,
  "pal.plugin.hostPanel": 1,
  "pal.plugin.hostPanel.message": 2,
  "pal.plugin.hostPanel.workspace": 1,
  "pal.plugin.hostPanel.terminal": 1,
  "pal.plugin.hostPanel.webPreview": 2,
  "pal.frontend.webPreview.annotations": 2,
  "pal.frontend.webPreview.extensions": 3,
  "pal.plugin.hostPanel.overlays": 1,
  "pal.plugin.hostPanel.menu.controls": 1,
  "pal.plugin.hostPanel.menu.content": 1,
  "pal.command.execute": 1,
  "pal.ui.command.execute": 1,
  "pal.ui.audio.prepareCommand": 1,
  "pal.frontend.command.isAvailable": 1,
  "pal.host.files.navigation": 1,
  "pal.frontend.context": 1,
  "pal.frontend.terminal.lifecycle": 1,
  "pal.command.callable": 1,
  "pal.plugin.providers": 1,
  "pal.frontend.providers": 1,
  "pal.command.dispatch": 1,
  "pal.plugin.slots": 1,
  "pal.plugin.declarations": 2,
  "pal.plugin.files.commands": 8,
  "pal.permission.clipboard.write": 1,
  "pal.permission.fs.read": 1,
  "pal.permission.fs.write": 1,
  "pal.permission.desktop.windows": 1,
  "pal.context.desktopWindows": 1,
  "pal.context.desktopWindows.open": 1,
  "pal.plugin.api": 1,
  "pal.plugin.lightweight": 1,
  "pal.frontend.workspace.current": 1,
  "pal.frontend.workspace.readDirectory": 1,
  "pal.permission.host.inject": 1,
  "pal.permission.prompts.read": 1,
  "pal.permission.prompts.write": 1,
  "pal.permission.plugins.manage": 1,
  "pal.permission.history.read": 1,
  "pal.permission.runs.observe": 1,
  "pal.permission.tools.intercept": 1,
  "pal.permission.notifications.show": 1,
  "pal.permission.runs.schedule": 1,
  "pal.permission.runs.delegate": 1,
  "pal.permission.models.generate": 1,
  "pal.permission.audio.record": 1,
  "pal.permission.process.spawn": 1,
  "pal.permission.network.fetch": 1,
  "pal.permission.browser.control": 1,
  "pal.permission.storage.read": 1,
  "pal.permission.storage.write": 1,
  "pal.extension.ui.workbench": 1,
  "pal.extension.conversation.before-composer": 1,
  "pal.extension.conversation.header": 1,
  "pal.extension.conversation.composer": 1,
  "pal.extension.composer.environment": 1,
  "pal.extension.conversation.stage": 1,
  "pal.extension.window.overlay": 1,
  "pal.extension.tool.result": 1,
  "pal.extension.tool.approval": 1,
  "pal.extension.ui.settings": 1,
  "pal.context.scopeSignal": 1,
  "pal.context.notifications": 1,
  "pal.context.scheduling": 1,
  "pal.context.revisions": 1,
  "pal.context.services": 1,
  "pal.context.resourcePath": 1,
  "pal.context.localData": 1,
  "pal.context.localData.getSecret": 1,
  "pal.context.localData.hasSecret": 1,
  "pal.context.localData.setSecret": 1,
  "pal.context.localData.deleteSecret": 1,
  "pal.connections.tasks": 1,
  "pal.resources.images": 1,
  "pal.context.webPages": 1,
  "pal.context.panels": 1,
  "pal.context.config": 1,
  "pal.context.invalidateUi": 1,
  "pal.context.runBackground": 1,
  "pal.context.signal": 1,
  "pal.context.pluginId": 1,
  "pal.context.storagePath": 1,
  "pal.context.grantedPermissions": 1,
  "pal.context.promptDocuments": 1,
  "pal.context.delegation": 1,
  "pal.context.requestObservation": 1,
  "pal.context.history": 1,
  "pal.context.notifications.onAction": 1,
  "pal.context.notifications.publish": 1,
  "pal.context.notifications.update": 1,
  "pal.context.notifications.show": 1,
  "pal.context.scheduling.options": 1,
  "pal.context.scheduling.prepare": 1,
  "pal.context.scheduling.workspace": 1,
  "pal.context.scheduling.archiveWorkspace": 1,
  "pal.context.scheduling.workspaceStatus": 1,
  "pal.context.scheduling.createWorkspaceBranch": 1,
  "pal.context.scheduling.target": 1,
  "pal.context.scheduling.inspect": 1,
  "pal.context.scheduling.capture": 1,
  "pal.context.scheduling.start": 1,
  "pal.context.scheduling.startRole": 1,
  "pal.context.scheduling.continueRole": 1,
  "pal.context.scheduling.stop": 1,
  "pal.context.scheduling.result": 1,
  "pal.context.scheduling.snapshot": 1,
  "pal.context.revisions.execute": 1,
  "pal.context.localData.protect": 1,
  "pal.context.localData.unprotect": 1,
  "pal.context.localData.cookies": 1,
  "pal.context.localData.setCookie": 1,
  "pal.context.webPages.execute": 1,
  "pal.context.panels.open": 1,
  "pal.context.panels.close": 1,
  "pal.context.config.read": 1,
  "pal.context.promptDocuments.inspect": 1,
  "pal.context.delegation.options": 1,
  "pal.context.delegation.spawn": 1,
  "pal.context.delegation.list": 1,
  "pal.context.delegation.wait": 1,
  "pal.context.delegation.stop": 1,
  "pal.context.history.execute": 1,
};
export function requiredHostCapabilities(
  manifest: PluginManifest,
): Record<string, number> {
  const result: Record<string, number> = {
    "pal.plugin.api": manifest.apiVersion,
  };
  if (manifest.tools?.some((tool) => tool.workspaceEffects))
    result["pal.plugin.tools.workspaceEffects"] = 1;
  if (
    manifest.declarations?.consumes?.commands?.some((c) =>
      c.id.startsWith("pal.process."),
    )
  )
    result["pal.plugin.process.commands"] = 1;
  for (const command of manifest.declarations?.consumes?.commands ?? [])
    if (
      [...PUBLIC_COMMAND_DEFINITIONS, ...FRONTEND_COMMAND_DEFINITIONS].some(
        (definition) => definition.id === command.id,
      )
    )
      result[command.id] = 1;
  if (manifest.promptSections?.length) result["pal.plugin.promptSections"] = 1;
  if (manifest.lightweight) result["pal.plugin.lightweight"] = 1;
  for (const name of manifest.extensions ?? [])
    result[`pal.extension.${name.slice(4)}`] = 1;
  const ownPermissions = new Set(
    manifest.declarations?.provides?.permissions?.map((p) => p.id) ?? [],
  );
  if (manifest.declarations) result["pal.plugin.declarations"] = 1;
  if (
    manifest.declarations?.consumes?.commands?.some(
      (c) => c.id === "pal.fs.read" || c.id === "pal.fs.write",
    )
  )
    result["pal.plugin.files.commands"] = 1;
  for (const name of manifest.permissions ?? [])
    if (!ownPermissions.has(name))
      result[`pal.permission.${name.slice(4)}`] = 1;
  for (const [name, version] of Object.entries(manifest.requiresHost ?? {}))
    result[name] = Math.max(result[name] ?? 0, version);
  return result;
}
export function hostCompatibilityIssues(
  manifest: PluginManifest,
  available = HOST_CAPABILITIES,
): string[] {
  return Object.entries(requiredHostCapabilities(manifest))
    .filter(
      ([name, version]) =>
        !Object.hasOwn(available, name) || available[name]! < version,
    )
    .map(
      ([name, version]) => `Unsupported host capability: ${name}@${version}`,
    );
}
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
/** Updating approved code never silently changes authority or configuration shape. */
export function samePluginApproval(
  a: PluginManifest,
  b: PluginManifest,
): boolean {
  const fields = [
    "lightweight",
    "config",
    "configScope",
    "activationScope",
    "dependencies",
    "consumes",
    "provides",
    "hostInjection",
    "hostRenderers",
    "frontends",
  ] as const;
  return (
    a.id === b.id &&
    stable([...(a.permissions ?? [])].sort()) ===
      stable([...(b.permissions ?? [])].sort()) &&
    fields.every((key) => stable(a[key]) === stable(b[key]))
  );
}

/** Stable type-to-capability mapping used by the compiler. */
export const HOST_CAPABILITY_TYPES: Readonly<
  Record<string, readonly string[]>
> = {
  AgentPluginContext: ["pal.context"],
  PluginContext: ["pal.context"],
  PluginDesktopWindowsApi: ["pal.context.desktopWindows"],
  PluginNotificationsApi: ["pal.context.notifications"],
  "PublicInteractionsApi.toast": ["pal.toast"],
  "PublicInteractionsApi.message": ["pal.message"],
  "PublicInteractionsApi.dialog": ["pal.dialog"],
  "PublicInteractionsApi.picker": ["pal.picker"],
  "PublicCapabilitiesApi.notification": ["pal.notification"],
  PublicTasksApi: ["pal.tasks"],
  PluginSchedulingApi: ["pal.context.scheduling"],
  PluginRevisionsApi: ["pal.context.revisions"],
  PluginLocalDataApi: ["pal.context.localData"],
  WebPagesApi: ["pal.context.webPages"],
  PluginPanelsApi: ["pal.context.panels"],
  PluginConfigApi: ["pal.context.config"],
  PluginPromptDocumentsApi: ["pal.context.promptDocuments"],
  PluginDelegationApi: ["pal.context.delegation"],
  PluginHistoryApi: ["pal.context.history"],
};

/** This product is unreleased; revisions do not claim a published release date. */
export const HOST_CAPABILITY_RELEASES: Readonly<
  Record<string, Readonly<Record<number, string | null>>>
> = Object.fromEntries(
  Object.entries(HOST_CAPABILITIES).map(([id, revision]) => [
    id,
    Object.fromEntries(
      Array.from({ length: revision }, (_, index) => [index + 1, null]),
    ),
  ]),
);
export function minimumHostVersion(
  requirements: Readonly<Record<string, number>>,
): string {
  let minimum = "0.1.0";
  const compare = (a: string, b: string) => {
    const aa = a.split(".").map(Number),
      bb = b.split(".").map(Number);
    return (
      aa
        .map((value, index) => value - bb[index]!)
        .find((value) => value !== 0) ?? 0
    );
  };
  for (const [name, version] of Object.entries(requirements)) {
    const since = HOST_CAPABILITY_RELEASES[name]?.[version];
    if (since === undefined)
      throw new Error(
        `Unregistered host capability revision: ${name}@${version}`,
      );
    if (since !== null && compare(since, minimum) > 0) minimum = since;
  }
  return minimum;
}
