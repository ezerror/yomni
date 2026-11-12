import type { PluginManifest } from "./plugins";
import { PUBLIC_COMMAND_DEFINITIONS } from "./public-commands";
import { FRONTEND_COMMAND_DEFINITIONS } from "./frontend-commands";
import { WORKSPACE_MODE_KIND, WORKSPACE_MODE_SLOT } from "./workspace-mode";
/** Versions belong to individual contracts, not to the plugin release date. */
export const HOST_CAPABILITIES: Readonly<Record<string, number>> = {
  "pal.plugins.bundle": 1,
  "pal.host.attachments.extract-document": 1,
  "pal.host.attachments.transcribe-audio": 1,
  "pal.ui.workbench.hostRenderer": 2,
  "pal.ui.workbench.openConversation": 1,
  "pal.ui.workspace-mode": 1,
  "pal.ui.workspace-mode.conversation-routing": 1,
  "pal.ui.workspace-mode.layout": 2,
  "pal.plugin.connectors": 1,
  "pal.conversations.history.inheritedOrigins": 1,
  "pal.conversations.executors": 1,
  "pal.conversations.runs": 1,
  "pal.conversations.interactions": 1,
  "pal.services.dynamicBindings": 1,
  "pal.context.selectService": 1,
  "pal.context.catalog": 1,
  "pal.context.catalog.revision": 1,
  "pal.context.withCallPolicy": 1,
  "pal.services.callerAuthority": 1,
  "pal.permissions.providers": 1,
  "pal.permissions.optional": 1,
  "pal.conversations.executors.settings": 1,
  "pal.conversations.executors.identity": 1,
  "pal.conversations.executors.policy-mode": 1,
  "pal.conversations.executors.resolve": 1,
  "pal.conversation.welcome": 1,
  "pal.conversation.composerMode.locales": 1,
  "pal.ui.form.extended": 1,
  "pal.runs.delegate.roles": 1,
  "pal.context.delegation": 1,
  "pal.context.delegation.options": 2,
  "pal.context.delegation.roles": 1,
  "pal.context.delegation.spawn": 1,
  "pal.context.delegation.list": 1,
  "pal.context.delegation.wait": 1,
  "pal.context.delegation.stop": 1,
  "pal.extension.conversation.welcome.hero": 1,
  "pal.extension.conversation.welcome.context": 1,
  "pal.extension.conversation.welcome.body": 1,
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
  "pal.frontend.open-settings.host-pages": 1,
  "pal.command.accountMenu": 1,
  "pal.command.accountMenu.dynamic": 1,
  "pal.plugin.process.commands": 4,
  "pal.plugin.runChanges.commands": 1,
  "pal.context.command": 1,
  "pal.context.processPort": 1,
  "pal.toast.show": 1,
  "pal.message.show": 1,
  "pal.dialog.alert": 1,
  "pal.dialog.confirm": 1,
  "pal.dialog.prompt": 1,
  "pal.picker.directory": 1,
  "pal.picker.files": 1,
  "pal.tasks.submit": 1,
  "pal.tasks.start": 1,
  "pal.tasks.scope.plugin": 1,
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
  "pal.extension.ui.panel": 1,
  "pal.plugin.hostPanel": 1,
  "pal.plugin.hostPanel.message": 3,
  "pal.plugin.hostPanel.workspace": 1,
  "pal.plugin.hostPanel.terminal": 1,
  "pal.plugin.hostPanel.webPreview": 2,
  "pal.frontend.webPreview.annotations": 3,
  "pal.frontend.webPreview.extensions": 3,
  "pal.plugin.hostPanel.overlays": 1,
  "pal.plugin.hostPanel.menu.controls": 1,
  "pal.plugin.hostPanel.menu.content": 1,
  "pal.command.execute": 1,
  "pal.ui.command.execute": 1,
  "pal.ui.audio.prepareCommand": 1,
  "pal.frontend.command.isAvailable": 1,
  "pal.host.files.navigation": 1,
  "pal.frontend.terminal.lifecycle": 1,
  "pal.command.callable": 1,
  "pal.plugin.providers": 1,
  "pal.context.providers": 1,
  "pal.frontend.providers": 1,
  "pal.frontend.services": 1,
  "pal.frontend.httpRoutes": 1,
  "pal.command.dispatch": 1,
  "pal.plugin.slots": 2,
  "pal.plugin.declarations": 3,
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
  "pal.permission.history.write": 1,
  "pal.permission.app-workspaces.read": 1,
  "pal.permission.app-workspaces.write": 1,
  "pal.permission.app-executors.read": 1,
  "pal.permission.app-projects.read": 1,
  "pal.permission.app-projects.write": 1,
  "pal.permission.app-conversations.read": 1,
  "pal.permission.app-conversations.write": 1,
  "pal.permission.app-runs.execute": 1,
  "pal.permission.app-runs.observe": 1,
  "pal.permission.app-runs.respond": 1,
  "pal.permission.runs.observe": 1,
  "pal.permission.runs.interact": 1,
  "pal.permission.runs.intercept": 1,
  "pal.plugin.runHooks": 1,
  "pal.permission.tools.intercept": 1,
  "pal.permission.notifications.show": 1,
  "pal.permission.runs.schedule": 1,
  "pal.permission.runs.delegate": 1,
  "pal.permission.models.generate": 1,
  "pal.context.scheduling": 1,
  "pal.context.scheduling.model-options": 1,
  "pal.context.scheduling.executor": 1,
  "pal.context.scheduling.presentation.locales": 1,
  "pal.permission.audio.record": 1,
  "pal.permission.process.spawn": 1,
  "pal.permission.network.fetch": 1,
  "pal.permission.browser.control": 1,
  "pal.permission.storage.read": 1,
  "pal.permission.storage.write": 1,
  "pal.extension.ui.workbench": 1,
  "pal.extension.conversation.before-composer": 1,
  "pal.extension.conversation.header": 1,
  "pal.extension.conversation.header.entry": 1,
  "pal.extension.conversation.composer": 1,
  "pal.extension.conversation.composer.dock": 1,
  "pal.extension.sidebar.footer.action": 1,
  "pal.extension.settings.general.item": 1,
  "pal.extension.settings.theme.item": 1,
  "pal.extension.composer.environment": 1,
  "pal.extension.conversation.stage": 1,
  "pal.extension.window.overlay": 2,
  "pal.extension.tool.result": 1,
  "pal.extension.tool.approval": 1,
  "pal.extension.ui.settings": 1,
  "pal.context.lifetime": 2,
  "pal.services.context.ownerSignal": 1,
  "pal.services.context.authorizationSignal": 1,
  "pal.services.context.finalization": 1,
  "pal.services.events.completion": 1,
  "pal.context.resources": 1,
  "pal.context.services": 1,
  "pal.context.serviceEvents": 1,
  "pal.context.resourcePath": 1,
  "pal.context.localData": 1,
  "pal.context.localData.getSecret": 1,
  "pal.context.localData.hasSecret": 1,
  "pal.context.localData.setSecret": 1,
  "pal.context.localData.deleteSecret": 1,
  "pal.connections.tasks": 1,
  "pal.context.webPages": 1,
  "pal.context.webPages.extensions": 1,
  "pal.context.sandboxDocuments": 1,
  "pal.plugin.hostPanel.documents": 1,
  "pal.plugin.hostPanel.contentDirective": 1,
  "pal.plugin.hostPanel.followUp": 1,
  "pal.context.panels": 1,
  "pal.context.config": 1,
  "pal.context.invalidateUi": 1,
  "pal.context.runBackground": 1,
  "pal.context.signal": 1,
  "pal.context.pluginId": 1,
  "pal.context.storagePath": 1,
  "pal.context.userDataPath": 1,
  "pal.context.grantedPermissions": 1,
  "pal.context.promptDocuments": 1,
  "pal.context.localData.protect": 1,
  "pal.context.localData.unprotect": 1,
  "pal.context.localData.cookies": 1,
  "pal.context.localData.setCookie": 1,
  "pal.context.webPages.execute": 1,
  "pal.context.panels.open": 1,
  "pal.context.panels.close": 1,
  "pal.context.config.read": 1,
  "pal.context.promptDocuments.inspect": 1,
};
export function requiredHostCapabilities(
  manifest: PluginManifest,
): Record<string, number> {
  const result: Record<string, number> = {
    "pal.plugin.api": manifest.apiVersion,
  };
  if (manifest.optionalPermissions?.length)
    result["pal.permissions.optional"] = 1;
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
  if (manifest.connectors?.length) result["pal.plugin.connectors"] = 1;
  if (
    Object.values(manifest.consumes ?? {}).some(
      (requirement) => requirement.bindingMode === "dynamic",
    )
  )
    result["pal.services.dynamicBindings"] = 1;
  if (manifest.lightweight) result["pal.plugin.lightweight"] = 1;
  if (manifest.frontends && manifest.consumes)
    result["pal.frontend.services"] = 1;
  if (manifest.httpRoutes?.length) result["pal.frontend.httpRoutes"] = 1;
  for (const name of manifest.extensions ?? [])
    result[`pal.extension.${name.slice(4)}`] = 1;
  const ownPermissions = new Set(
    manifest.declarations?.provides?.permissions?.map((p) => p.id) ?? [],
  );
  if (manifest.declarations) result["pal.plugin.declarations"] = 1;
  const workspaceModes =
    manifest.declarations?.consumes?.slots?.filter((entry) =>
      "slot" in entry.target
        ? entry.target.slot === WORKSPACE_MODE_SLOT
        : entry.target.kind === WORKSPACE_MODE_KIND,
    ) ?? [];
  if (workspaceModes.length) result["pal.ui.workspace-mode"] = 1;
  if (workspaceModes.some((entry) => entry.content.layout === "shared"))
    result["pal.ui.workspace-mode.layout"] = 2;
  if (
    workspaceModes.some((entry) =>
      ["resolveConversation", "conversationSource"].some((field) =>
        Object.hasOwn(entry.content, field),
      ),
    )
  )
    result["pal.ui.workspace-mode.conversation-routing"] = 1;
  if (
    manifest.declarations?.provides?.access?.some(
      (entry) =>
        entry.group !== undefined ||
        entry.tags !== undefined ||
        entry.effects !== undefined,
    )
  )
    result["pal.plugin.declarations"] = 3;
  if (
    manifest.declarations?.consumes?.commands?.some(
      (c) => c.id === "pal.fs.read" || c.id === "pal.fs.write",
    )
  )
    result["pal.plugin.files.commands"] = 1;
  for (const name of manifest.permissions ?? []) {
    if (ownPermissions.has(name)) continue;
    const capability = `pal.permission.${name.slice(4)}`;
    // Plugin-defined authority is supplied by the resolved provider graph,
    // rather than requiring every host build to know every plugin namespace.
    if (Object.hasOwn(HOST_CAPABILITIES, capability)) result[capability] = 1;
    else result["pal.permissions.providers"] = 1;
  }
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
    "bundle",
    "connectors",
    "lightweight",
    "config",
    "dependencies",
    "consumes",
    "provides",
    "hostInjection",
    "hostRenderers",
    "frontends",
    "httpRoutes",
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
  AgentPluginCapabilities: ["pal.context"],
  DesktopPluginCapabilities: ["pal.context"],
  WorkspacePluginCapabilities: ["pal.context"],
  PluginContext: ["pal.context"],
  PluginCatalogApi: ["pal.context.catalog"],
  PluginCallPolicy: ["pal.context.withCallPolicy"],
  ServiceCallerAuthority: ["pal.services.callerAuthority"],
  PluginDelegationApi: ["pal.context.delegation"],
  PluginDesktopWindowsApi: ["pal.context.desktopWindows"],
  PluginHostWorkbenchApi: ["pal.ui.workbench.hostRenderer"],
  PluginHostWorkbenchProps: ["pal.ui.workbench.hostRenderer"],
  PluginHostEntryProps: ["pal.extension.conversation.header.entry"],
  "PublicInteractionsApi.toast": ["pal.toast"],
  "PublicInteractionsApi.message": ["pal.message"],
  "PublicInteractionsApi.dialog": ["pal.dialog"],
  "PublicInteractionsApi.picker": ["pal.picker"],
  PublicTasksApi: ["pal.tasks"],
  PluginTasksApi: ["pal.tasks"],
  PluginLocalDataApi: ["pal.context.localData"],
  WebPagesApi: ["pal.context.webPages"],
  PluginPanelsApi: ["pal.context.panels"],
  PluginConfigApi: ["pal.context.config"],
  PluginPromptDocumentsApi: ["pal.context.promptDocuments"],
};

/** Some value objects share one atomic capability rather than versioning every field. */
export const HOST_CAPABILITY_MEMBERS: Readonly<
  Record<string, readonly string[]>
> = {
  "PluginWorkspaceModeProps.renderLayout": ["pal.ui.workspace-mode.layout"],
  "PluginContext.tasks": ["pal.tasks.start"],
  ...Object.fromEntries(
    ["title", "context", "scope", "signal", "run"].map((name) => [
      `PluginTaskStart.${name}`,
      ["pal.tasks.start"],
    ]),
  ),
  "PluginTaskContext.invocation": ["pal.tasks.start"],
  ...Object.fromEntries(
    ["list", "changes"].map((name) => [
      `PluginCatalogApi.${name}`,
      ["pal.context.catalog"],
    ]),
  ),
  ...Object.fromEntries(
    [
      "pluginId",
      "grantedPermissions",
      "manifest",
      "signal",
      "available",
      "permissionBudget",
      "readOnly",
    ].map((name) => [
      `ServiceCallerAuthority.${name}`,
      ["pal.services.callerAuthority"],
    ]),
  ),
  ...Object.fromEntries(
    ["permissionBudget", "readOnly"].map((name) => [
      `PluginCallPolicy.${name}`,
      ["pal.context.withCallPolicy"],
    ]),
  ),
  "ServiceCallContext.callerAuthority": ["pal.services.callerAuthority"],
  "PluginCatalogApi.revision": [
    "pal.context.catalog",
    "pal.context.catalog.revision",
  ],
  "ServiceCallContext.authorizationSignal": [
    "pal.services.context.authorizationSignal",
  ],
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
