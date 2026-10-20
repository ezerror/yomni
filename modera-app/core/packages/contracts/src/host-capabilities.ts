import type { PluginManifest } from "./plugins";
/** Versions belong to individual contracts, not to the plugin release date. */
export const HOST_CAPABILITIES: Readonly<Record<string, number>> = {
  "plugin.promptSections": 1,
  "plugin.providers.approval": 1,
  "plugin.browser.navigation": 1,
  "frontend.webPreview.tabs": 2,
  "frontend.webPreview.contextMenu": 2,
  "frontend.webPreview.pageTools": 1,
  "settings.commands": 1,
  "commands.accountMenu": 1,
  "plugin.process.commands": 2,
  "plugin.runChanges.commands": 1,
  "context.commands": 1,
  "context.processPort": 1,
  "context.notification": 1,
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
  "context.public": 1,
  "frontend.toast": 1,
  "frontend.message": 1,
  "frontend.dialog": 1,
  "frontend.picker": 1,
  "frontend.tasks": 1,
  "frontend.notification": 1,
  "extension.ui.panel": 1,
  "plugin.hostPanel": 1,
  "plugin.hostPanel.message": 2,
  "plugin.hostPanel.workspace": 1,
  "plugin.hostPanel.terminal": 1,
  "plugin.hostPanel.webPreview": 2,
  "frontend.webPreview.annotations": 2,
  "frontend.webPreview.extensions": 3,
  "plugin.hostPanel.overlays": 1,
  "plugin.hostPanel.menu.controls": 1,
  "plugin.hostPanel.menu.content": 1,
  "frontend.commands.execute": 1,
  "frontend.commands.isAvailable": 1,
  "host.files.navigation": 1,
  "frontend.context": 1,
  "frontend.terminal.lifecycle": 1,
  "plugin.commands.callable": 1,
  "plugin.providers": 1,
  "frontend.providers": 1,
  "plugin.commands.dispatch": 1,
  "plugin.slots": 1,
  "plugin.declarations": 2,
  "plugin.files.commands": 8,
  "permission.clipboard.write": 1,
  "permission.fs.read": 1,
  "permission.fs.write": 1,
  "permission.desktop.windows": 1,
  "context.desktopWindows": 1,
  "context.desktopWindows.open": 1,
  "plugin.api": 1,
  "plugin.lightweight": 1,
  "frontend.workspace.current": 1,
  "frontend.workspace.readDirectory": 1,
  "permission.host.inject": 1,
  "permission.prompts.read": 1,
  "permission.prompts.write": 1,
  "permission.plugins.manage": 1,
  "permission.history.read": 1,
  "permission.runs.observe": 1,
  "permission.tools.intercept": 1,
  "permission.notifications.show": 1,
  "permission.runs.schedule": 1,
  "permission.runs.delegate": 1,
  "permission.models.generate": 1,
  "permission.audio.record": 1,
  "permission.workspace.read": 1,
  "permission.workspace.write": 1,
  "permission.process.spawn": 1,
  "permission.network.fetch": 1,
  "permission.browser.control": 1,
  "permission.storage.read": 1,
  "permission.storage.write": 1,
  "extension.workbench": 1,
  "extension.panel": 1,
  "extension.conversation.before-composer": 1,
  "extension.conversation.header": 1,
  "extension.conversation.composer": 1,
  "extension.composer.environment": 1,
  "extension.conversation.stage": 1,
  "extension.window.overlay": 1,
  "extension.tool.result": 1,
  "extension.tool.approval": 1,
  "extension.settings": 1,
  "context.scopeSignal": 1,
  "context.notifications": 1,
  "context.scheduling": 1,
  "context.revisions": 1,
  "context.services": 1,
  "context.resourcePath": 1,
  "context.localData": 1,
  "context.webPages": 1,
  "context.panels": 1,
  "context.config": 1,
  "context.invalidateUi": 1,
  "context.runBackground": 1,
  "context.signal": 1,
  "context.pluginId": 1,
  "context.storagePath": 1,
  "context.grantedPermissions": 1,
  "context.promptDocuments": 1,
  "context.delegation": 1,
  "context.requestObservation": 1,
  "context.history": 1,
  "context.notifications.onAction": 1,
  "context.notifications.publish": 1,
  "context.notifications.update": 1,
  "context.notifications.show": 1,
  "context.scheduling.options": 1,
  "context.scheduling.prepare": 1,
  "context.scheduling.workspace": 1,
  "context.scheduling.archiveWorkspace": 1,
  "context.scheduling.workspaceStatus": 1,
  "context.scheduling.createWorkspaceBranch": 1,
  "context.scheduling.target": 1,
  "context.scheduling.inspect": 1,
  "context.scheduling.capture": 1,
  "context.scheduling.start": 1,
  "context.scheduling.startRole": 1,
  "context.scheduling.continueRole": 1,
  "context.scheduling.stop": 1,
  "context.scheduling.result": 1,
  "context.scheduling.snapshot": 1,
  "context.revisions.execute": 1,
  "context.localData.imagegen": 1,
  "context.localData.imagegen.status": 1,
  "context.localData.imagegen.save": 1,
  "context.localData.imagegen.clear": 1,
  "context.localData.imagegen.generate": 1,
  "context.localData.protect": 1,
  "context.localData.unprotect": 1,
  "context.localData.cookies": 1,
  "context.localData.setCookie": 1,
  "context.webPages.execute": 1,
  "context.panels.open": 1,
  "context.panels.close": 1,
  "context.config.read": 1,
  "context.promptDocuments.inspect": 1,
  "context.delegation.options": 1,
  "context.delegation.spawn": 1,
  "context.delegation.list": 1,
  "context.delegation.wait": 1,
  "context.delegation.stop": 1,
  "context.history.execute": 1,
};
export function requiredHostCapabilities(
  manifest: PluginManifest,
): Record<string, number> {
  const result: Record<string, number> = { "plugin.api": manifest.apiVersion };
  if (
    manifest.declarations?.consumes?.commands?.some((c) =>
      c.id.startsWith("process."),
    )
  )
    result["plugin.process.commands"] = 1;
  for (const capability of manifest.declarations?.consumes?.host ?? []) {
    result[
      capability.id === "pal.tasks"
        ? "pal.tasks"
        : capability.id === "pal.notification"
          ? "pal.notification.publish"
          : "pal.interactions"
    ] = 1;
  }
  if (manifest.promptSections?.length) result["plugin.promptSections"] = 1;
  if (manifest.lightweight) result["plugin.lightweight"] = 1;
  for (const name of manifest.extensions ?? []) result[`extension.${name}`] = 1;
  const ownPermissions = new Set(
    manifest.declarations?.provides?.permissions?.map((p) => p.id) ?? [],
  );
  if (manifest.declarations) result["plugin.declarations"] = 1;
  if (
    manifest.declarations?.consumes?.commands?.some(
      (c) => c.id === "fs.read" || c.id === "fs.write",
    )
  )
    result["plugin.files.commands"] = 1;
  for (const name of manifest.permissions ?? [])
    if (!ownPermissions.has(name)) result[`permission.${name}`] = 1;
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
  AgentPluginContext: ["context"],
  PluginContext: ["context"],
  PluginDesktopWindowsApi: ["context.desktopWindows"],
  PluginNotificationsApi: ["context.notifications"],
  "PublicInteractionsApi.toast": ["pal.toast"],
  "PublicInteractionsApi.message": ["pal.message"],
  "PublicInteractionsApi.dialog": ["pal.dialog"],
  "PublicInteractionsApi.picker": ["pal.picker"],
  "PublicCapabilitiesApi.notification": ["pal.notification"],
  PublicTasksApi: ["pal.tasks"],
  PluginSchedulingApi: ["context.scheduling"],
  PluginRevisionsApi: ["context.revisions"],
  PluginLocalDataApi: ["context.localData"],
  "PluginLocalDataApi.imagegen": ["context.localData.imagegen"],
  WebPagesApi: ["context.webPages"],
  PluginPanelsApi: ["context.panels"],
  PluginConfigApi: ["context.config"],
  PluginPromptDocumentsApi: ["context.promptDocuments"],
  PluginDelegationApi: ["context.delegation"],
  PluginHistoryApi: ["context.history"],
};

/** First supported release; null marks unreleased revisions gated by requiresHost. */
export const HOST_CAPABILITY_RELEASES: Readonly<
  Record<string, Readonly<Record<number, string | null>>>
> = {
  "plugin.providers.approval": { "1": null },
  "plugin.browser.navigation": { "1": null },
  "frontend.webPreview.tabs": { "1": null, "2": null },
  "frontend.webPreview.contextMenu": { "1": null, "2": null },
  "frontend.webPreview.pageTools": { "1": null },
  "settings.commands": { "1": null },
  "commands.accountMenu": { "1": null },
  "frontend.terminal.lifecycle": { "1": null },
  "plugin.process.commands": { "1": null, "2": null },
  "plugin.runChanges.commands": { "1": null },
  "context.commands": { "1": null },
  "context.processPort": { "1": null },
  "plugin.declarations": { "1": null, "2": null },
  "plugin.files.commands": {
    "1": null,
    "2": null,
    "3": null,
    "4": null,
    "5": null,
    "6": null,
    "7": null,
    "8": null,
  },
  "plugin.commands.callable": { "1": null },
  "plugin.providers": { "1": null },
  "frontend.providers": { "1": null },
  "plugin.commands.dispatch": { "1": null },
  "frontend.commands.execute": { "1": null },
  "frontend.commands.isAvailable": { "1": null },
  "host.files.navigation": { "1": null },
  "extension.ui.panel": { "1": null },
  "plugin.slots": { "1": null },
  "plugin.hostPanel": { "1": null },
  "plugin.hostPanel.workspace": { "1": null },
  "plugin.hostPanel.terminal": { "1": null },
  "plugin.hostPanel.webPreview": { "1": null, "2": null },
  "frontend.webPreview.annotations": { "1": null, "2": null },
  "frontend.webPreview.extensions": { "1": null, "2": null, "3": null },
  "plugin.hostPanel.overlays": { "1": null },
  "plugin.hostPanel.menu.controls": { "1": null },
  "plugin.hostPanel.menu.content": { "1": null },
  "context.notification": { "1": null },
  "pal.toast.show": { "1": null },
  "pal.message.show": { "1": null },
  "pal.dialog.alert": { "1": null },
  "pal.dialog.confirm": { "1": null },
  "plugin.promptSections": { "1": null },
  "pal.dialog.prompt": { "1": null },
  "pal.picker.directory": { "1": null },
  "pal.picker.files": { "1": null },
  "pal.notification.publish": { "1": null },
  "pal.notification.update": { "1": null },
  "pal.tasks.submit": { "1": null },
  "pal.tasks.list": { "1": null },
  "pal.tasks.get": { "1": null },
  "pal.interactions": { "1": null },
  "pal.tasks": { "1": null },
  "context.public": { "1": null },
  "frontend.toast": { "1": null },
  "frontend.message": { "1": null },
  "frontend.dialog": { "1": null },
  "frontend.picker": { "1": null },
  "frontend.tasks": { "1": null },
  "frontend.notification": { "1": null },
  "permission.desktop.windows": { "1": "0.1.0" },
  "context.desktopWindows": { "1": "0.1.0" },
  "context.desktopWindows.open": { "1": "0.1.0" },
  "plugin.api": {
    "1": "0.1.0",
  },
  "permission.host.inject": {
    "1": "0.1.0",
  },
  "permission.prompts.read": {
    "1": "0.1.0",
  },
  "permission.prompts.write": {
    "1": "0.1.0",
  },
  "permission.plugins.manage": {
    "1": "0.1.0",
  },
  "permission.history.read": {
    "1": "0.1.0",
  },
  "permission.tools.intercept": { "1": "0.1.0" },
  "permission.runs.observe": {
    "1": "0.1.0",
  },
  "permission.notifications.show": {
    "1": "0.1.0",
  },
  "permission.runs.schedule": {
    "1": "0.1.0",
  },
  "permission.runs.delegate": {
    "1": "0.1.0",
  },
  "permission.models.generate": {
    "1": "0.1.0",
  },
  "permission.audio.record": {
    "1": "0.1.0",
  },
  "permission.workspace.read": {
    "1": "0.1.0",
  },
  "permission.workspace.write": {
    "1": "0.1.0",
  },
  "permission.process.spawn": {
    "1": "0.1.0",
  },
  "permission.network.fetch": {
    "1": "0.1.0",
  },
  "permission.browser.control": {
    "1": "0.1.0",
  },
  "permission.storage.read": {
    "1": "0.1.0",
  },
  "permission.storage.write": {
    "1": "0.1.0",
  },
  "extension.workbench": {
    "1": "0.1.0",
  },
  "extension.panel": {
    "1": "0.1.0",
  },
  "extension.conversation.before-composer": {
    "1": "0.1.0",
  },
  "extension.conversation.header": {
    "1": "0.1.0",
  },
  "extension.conversation.composer": {
    "1": "0.1.0",
  },
  "extension.composer.environment": {
    "1": "0.1.0",
  },
  "extension.conversation.stage": {
    "1": "0.1.0",
  },
  "extension.window.overlay": {
    "1": "0.1.0",
  },
  "extension.tool.result": {
    "1": "0.1.0",
  },
  "extension.tool.approval": {
    "1": "0.1.0",
  },
  "extension.settings": {
    "1": "0.1.0",
  },
  "context.scopeSignal": {
    "1": "0.1.0",
  },
  "context.notifications": {
    "1": "0.1.0",
  },
  "context.scheduling": {
    "1": "0.1.0",
  },
  "context.revisions": {
    "1": "0.1.0",
  },
  "context.services": {
    "1": "0.1.0",
  },
  "context.resourcePath": {
    "1": "0.1.0",
  },
  "context.localData": {
    "1": "0.1.0",
  },
  "context.webPages": {
    "1": "0.1.0",
  },
  "context.panels": {
    "1": "0.1.0",
  },
  "context.config": {
    "1": "0.1.0",
  },
  "context.invalidateUi": {
    "1": "0.1.0",
  },
  "context.runBackground": {
    "1": "0.1.0",
  },
  "context.signal": {
    "1": "0.1.0",
  },
  "context.pluginId": {
    "1": "0.1.0",
  },
  "context.storagePath": {
    "1": "0.1.0",
  },
  "context.grantedPermissions": {
    "1": "0.1.0",
  },
  "context.promptDocuments": {
    "1": "0.1.0",
  },
  "context.delegation": {
    "1": "0.1.0",
  },
  "context.requestObservation": {
    "1": "0.1.0",
  },
  "context.history": {
    "1": "0.1.0",
  },
  "context.notifications.onAction": {
    "1": "0.1.0",
  },
  "context.notifications.publish": {
    "1": "0.1.0",
  },
  "context.notifications.update": {
    "1": "0.1.0",
  },
  "context.notifications.show": {
    "1": "0.1.0",
  },
  "context.scheduling.options": {
    "1": "0.1.0",
  },
  "context.scheduling.prepare": {
    "1": "0.1.0",
  },
  "context.scheduling.workspace": {
    "1": "0.1.0",
  },
  "context.scheduling.archiveWorkspace": {
    "1": "0.1.0",
  },
  "context.scheduling.workspaceStatus": {
    "1": "0.1.0",
  },
  "context.scheduling.createWorkspaceBranch": {
    "1": "0.1.0",
  },
  "context.scheduling.target": {
    "1": "0.1.0",
  },
  "context.scheduling.inspect": {
    "1": "0.1.0",
  },
  "context.scheduling.capture": {
    "1": "0.1.0",
  },
  "context.scheduling.start": {
    "1": "0.1.0",
  },
  "context.scheduling.startRole": {
    "1": "0.1.0",
  },
  "context.scheduling.continueRole": {
    "1": "0.1.0",
  },
  "context.scheduling.stop": {
    "1": "0.1.0",
  },
  "context.scheduling.result": {
    "1": "0.1.0",
  },
  "context.scheduling.snapshot": {
    "1": "0.1.0",
  },
  "context.revisions.execute": {
    "1": "0.1.0",
  },
  "context.localData.imagegen": {
    "1": "0.1.0",
  },
  "context.localData.imagegen.status": {
    "1": "0.1.0",
  },
  "context.localData.imagegen.save": {
    "1": "0.1.0",
  },
  "context.localData.imagegen.clear": {
    "1": "0.1.0",
  },
  "context.localData.imagegen.generate": {
    "1": "0.1.0",
  },
  "context.localData.protect": {
    "1": "0.1.0",
  },
  "context.localData.unprotect": {
    "1": "0.1.0",
  },
  "context.localData.cookies": {
    "1": "0.1.0",
  },
  "context.localData.setCookie": {
    "1": "0.1.0",
  },
  "context.webPages.execute": {
    "1": "0.1.0",
  },
  "context.panels.open": {
    "1": "0.1.0",
  },
  "context.panels.close": {
    "1": "0.1.0",
  },
  "context.config.read": {
    "1": "0.1.0",
  },
  "context.promptDocuments.inspect": {
    "1": "0.1.0",
  },
  "context.delegation.options": {
    "1": "0.1.0",
  },
  "context.delegation.spawn": {
    "1": "0.1.0",
  },
  "context.delegation.list": {
    "1": "0.1.0",
  },
  "context.delegation.wait": {
    "1": "0.1.0",
  },
  "context.delegation.stop": {
    "1": "0.1.0",
  },
  "context.history.execute": {
    "1": "0.1.0",
  },
};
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
