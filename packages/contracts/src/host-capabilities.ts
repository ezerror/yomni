import type { PluginManifest } from "./plugins";
import { PUBLIC_COMMAND_DEFINITIONS } from "./public-commands";
import { FRONTEND_COMMAND_DEFINITIONS } from "./frontend-commands";
import { WORKSPACE_MODE_KIND, WORKSPACE_MODE_SLOT } from "./workspace-mode";
/** Versions belong to individual contracts, not to the plugin release date. */
export const HOST_CAPABILITIES: Readonly<Record<string, number>> = {
  "yomni.plugins.bundle": 1,
  "yomni.host.attachments.extract-document": 1,
  "yomni.host.attachments.transcribe-audio": 1,
  "yomni.ui.workbench.hostRenderer": 4,
  "yomni.ui.declarativeMount": 1,
  "yomni.ui.workbench.openConversation": 1,
  "yomni.ui.workspace-mode": 1,
  "yomni.ui.workspace-mode.conversation-routing": 1,
  "yomni.ui.workspace-mode.layout": 2,
  "yomni.ui.workspace-mode.sidebar-section": 1,
  "yomni.plugin.connectors": 1,
  "yomni.conversations.history.inheritedOrigins": 1,
  "yomni.conversations.executors": 1,
  "yomni.conversations.runs": 1,
  "yomni.conversations.interactions": 1,
  "yomni.services.dynamicBindings": 2,
    "yomni.context.selectService": 2,
  "yomni.context.catalog": 1,
  "yomni.context.catalog.revision": 1,
  "yomni.context.withCallPolicy": 1,
  "yomni.services.callerAuthority": 1,
  "yomni.permissions.providers": 1,
  "yomni.permissions.optional": 1,
  "yomni.conversations.executors.settings": 1,
  "yomni.conversations.executors.identity": 1,
  "yomni.conversations.executors.policy-mode": 1,
  "yomni.conversations.executors.resolve": 1,
  "yomni.conversation.welcome": 1,
  "yomni.conversation.composerMode.locales": 1,
  "yomni.conversation.composerMode.icon": 1,
  "yomni.ui.form.extended": 1,
  "yomni.runs.delegate.roles": 1,
  "yomni.context.delegation": 1,
  "yomni.context.delegation.options": 2,
  "yomni.context.delegation.roles": 1,
  "yomni.context.delegation.spawn": 1,
  "yomni.context.delegation.list": 1,
  "yomni.context.delegation.wait": 1,
  "yomni.context.delegation.stop": 1,
  "yomni.extension.conversation.welcome.hero": 1,
  "yomni.extension.conversation.welcome.context": 1,
  "yomni.extension.conversation.welcome.body": 1,
  ...Object.fromEntries(
    FRONTEND_COMMAND_DEFINITIONS.map((definition) => [definition.id, 1]),
  ),
  ...Object.fromEntries(
    PUBLIC_COMMAND_DEFINITIONS.map((definition) => [definition.id, 1]),
  ),
  "yomni.plugin.tools.workspaceEffects": 1,
  "yomni.plugin.promptSections": 1,
  "yomni.plugin.providers.approval": 1,
  "yomni.plugin.browser.navigation": 1,
  "yomni.frontend.webPreview.tabs": 2,
  "yomni.frontend.webPreview.contextMenu": 2,
  "yomni.frontend.webPreview.pageTools": 1,
  "yomni.command.settings": 1,
  "yomni.frontend.open-settings.host-pages": 1,
  "yomni.command.accountMenu": 1,
  "yomni.command.accountMenu.dynamic": 1,
  "yomni.plugin.process.commands": 4,
  "yomni.plugin.runChanges.commands": 1,
  "yomni.context.command": 1,
  "yomni.context.processPort": 1,
  "yomni.toast.show": 1,
  "yomni.message.show": 1,
  "yomni.dialog.alert": 1,
  "yomni.dialog.confirm": 1,
  "yomni.dialog.prompt": 1,
  "yomni.picker.directory": 1,
  "yomni.picker.files": 1,
  "yomni.tasks.submit": 1,
  "yomni.tasks.start": 1,
  "yomni.tasks.scope.plugin": 1,
  "yomni.tasks.list": 1,
  "yomni.tasks.get": 1,
  "yomni.interactions": 1,
  "yomni.tasks": 1,
  "yomni.context.public": 1,
  "yomni.frontend.toast": 1,
  "yomni.frontend.message": 1,
  "yomni.frontend.dialog": 1,
  "yomni.frontend.picker": 1,
  "yomni.frontend.tasks": 1,
  "yomni.extension.ui.panel": 1,
  "yomni.plugin.hostPanel": 1,
  "yomni.plugin.hostPanel.message": 3,
  "yomni.plugin.hostPanel.workspace": 1,
  "yomni.plugin.hostPanel.terminal": 1,
  "yomni.plugin.hostPanel.webPreview": 2,
  "yomni.frontend.webPreview.annotations": 3,
  "yomni.frontend.webPreview.extensions": 3,
  "yomni.plugin.hostPanel.overlays": 1,
  "yomni.plugin.hostPanel.menu.controls": 1,
  "yomni.plugin.hostPanel.menu.content": 1,
  "yomni.command.execute": 1,
  "yomni.ui.command.execute": 1,
  "yomni.ui.audio.prepareCommand": 1,
  "yomni.frontend.command.isAvailable": 1,
  "yomni.host.files.navigation": 1,
  "yomni.frontend.terminal.lifecycle": 1,
  "yomni.command.callable": 1,
  "yomni.plugin.providers": 1,
  "yomni.context.providers": 1,
  "yomni.frontend.providers": 1,
  "yomni.frontend.services": 1,
  "yomni.frontend.httpRoutes": 1,
  "yomni.command.dispatch": 1,
  "yomni.plugin.slots": 2,
  "yomni.ui.named-slots": 1,
  "yomni.plugin.declarations": 3,
  "yomni.plugin.files.commands": 8,
  "yomni.permission.clipboard.write": 1,
  "yomni.permission.fs.read": 1,
  "yomni.permission.fs.write": 1,
  "yomni.permission.desktop.windows": 1,
  "yomni.context.desktopWindows": 1,
  "yomni.context.desktopWindows.open": 1,
  "yomni.plugin.api": 1,
  "yomni.plugin.lightweight": 1,
  "yomni.plugins.revision.deploy": 1,
  "yomni.plugins.development": 1,
  "yomni.frontend.workspace.current": 1,
  "yomni.frontend.workspace.readDirectory": 1,
  "yomni.permission.host.inject": 1,
  "yomni.permission.prompts.read": 1,
  "yomni.permission.prompts.write": 1,
  "yomni.permission.plugins.manage": 1,
  "yomni.permission.history.read": 1,
  "yomni.permission.history.write": 1,
  "yomni.permission.app-workspaces.read": 1,
  "yomni.permission.app-workspaces.write": 1,
  "yomni.permission.app-executors.read": 1,
  "yomni.permission.app-projects.read": 1,
  "yomni.permission.app-projects.write": 1,
  "yomni.permission.app-conversations.read": 1,
  "yomni.permission.app-conversations.write": 1,
  "yomni.permission.app-runs.execute": 1,
  "yomni.permission.app-runs.observe": 1,
  "yomni.permission.app-runs.respond": 1,
  "yomni.permission.runs.observe": 1,
  "yomni.permission.runs.interact": 1,
  "yomni.permission.runs.intercept": 1,
  "yomni.plugin.runHooks": 1,
  "yomni.permission.tools.intercept": 1,
  "yomni.permission.notifications.show": 1,
  "yomni.permission.runs.schedule": 1,
  "yomni.permission.runs.delegate": 1,
  "yomni.permission.models.generate": 1,
  "yomni.context.scheduling": 1,
  "yomni.context.scheduling.model-options": 1,
  "yomni.context.scheduling.executor": 1,
  "yomni.context.scheduling.presentation.locales": 1,
  "yomni.permission.audio.record": 1,
  "yomni.permission.process.spawn": 1,
  "yomni.permission.network.fetch": 1,
  "yomni.permission.browser.control": 1,
  "yomni.permission.storage.read": 1,
  "yomni.permission.storage.write": 1,
  "yomni.extension.ui.workbench": 1,
  "yomni.extension.conversation.before-composer": 1,
  "yomni.extension.conversation.header": 1,
  "yomni.extension.conversation.header.entry": 1,
  "yomni.extension.conversation.composer": 1,
  "yomni.extension.conversation.composer.dock": 1,
  "yomni.extension.sidebar.footer.action": 1,
  "yomni.ui.sidebar.footer": 1,
  "yomni.extension.settings.general.item": 1,
  "yomni.extension.settings.theme.item": 1,
  "yomni.extension.composer.environment": 1,
  "yomni.extension.conversation.stage": 1,
  "yomni.extension.window.overlay": 2,
  "yomni.extension.tool.result": 1,
  "yomni.extension.tool.approval": 1,
  "yomni.extension.ui.settings": 1,
  "yomni.context.lifetime": 2,
  "yomni.services.context.ownerSignal": 1,
  "yomni.services.context.authorizationSignal": 1,
  "yomni.services.context.finalization": 1,
  "yomni.services.events.completion": 1,
  "yomni.context.resources": 1,
  "yomni.context.services": 1,
  "yomni.context.serviceEvents": 1,
  "yomni.context.resourcePath": 1,
  "yomni.context.localData": 1,
  "yomni.context.localData.getSecret": 1,
  "yomni.context.localData.hasSecret": 1,
  "yomni.context.localData.setSecret": 1,
  "yomni.context.localData.deleteSecret": 1,
  "yomni.connections.tasks": 1,
  "yomni.context.webPages": 1,
  "yomni.context.webPages.extensions": 1,
  "yomni.context.sandboxDocuments": 1,
  "yomni.plugin.hostPanel.documents": 1,
  "yomni.plugin.hostPanel.contentDirective": 1,
  "yomni.plugin.hostPanel.followUp": 1,
  "yomni.context.panels": 1,
  "yomni.context.config": 1,
  "yomni.context.invalidateUi": 1,
  "yomni.context.runBackground": 1,
  "yomni.context.signal": 1,
  "yomni.context.pluginId": 1,
  "yomni.context.storagePath": 1,
  "yomni.context.userDataPath": 1,
  "yomni.context.grantedPermissions": 1,
  "yomni.context.promptDocuments": 1,
  "yomni.context.localData.protect": 1,
  "yomni.context.localData.unprotect": 1,
  "yomni.context.localData.cookies": 1,
  "yomni.context.localData.setCookie": 1,
  "yomni.context.webPages.execute": 1,
  "yomni.context.panels.open": 1,
  "yomni.context.panels.splitPlacement": 1,
  "yomni.context.panels.reveal": 1,
  "yomni.context.panels.revealTask": 1,
  "yomni.context.panels.close": 1,
  "yomni.context.config.read": 1,
  "yomni.context.promptDocuments.inspect": 1,
};
export function requiredHostCapabilities(
  manifest: PluginManifest,
): Record<string, number> {
  const result: Record<string, number> = {
    "yomni.plugin.api": manifest.apiVersion,
  };
  if (manifest.optionalPermissions?.length)
    result["yomni.permissions.optional"] = 1;
  if (manifest.tools?.some((tool) => tool.workspaceEffects))
    result["yomni.plugin.tools.workspaceEffects"] = 1;
  if (
    manifest.declarations?.consumes?.commands?.some((c) =>
      c.id.startsWith("yomni.process."),
    )
  )
    result["yomni.plugin.process.commands"] = 1;
  for (const command of manifest.declarations?.consumes?.commands ?? [])
    if (
      [...PUBLIC_COMMAND_DEFINITIONS, ...FRONTEND_COMMAND_DEFINITIONS].some(
        (definition) => definition.id === command.id,
      )
    )
      result[command.id] = 1;
  if (manifest.promptSections?.length)
    result["yomni.plugin.promptSections"] = 1;
  if (manifest.connectors?.length) result["yomni.plugin.connectors"] = 1;
  for (const requirement of Object.values(manifest.consumes ?? {})) {
    if (requirement.bindingMode !== "dynamic") continue;
    result["yomni.services.dynamicBindings"] = 1;
    if (requirement.activation === "on-demand") {
      result["yomni.services.dynamicBindings"] = 2;
      break;
    }
  }
  if (manifest.declarativeUi) result["yomni.ui.declarativeMount"] = 1;
  if (manifest.lightweight) result["yomni.plugin.lightweight"] = 1;
  if (manifest.frontends && manifest.consumes)
    result["yomni.frontend.services"] = 1;
  if (manifest.httpRoutes?.length) result["yomni.frontend.httpRoutes"] = 1;
  for (const name of manifest.extensions ?? [])
    result[`yomni.extension.${name.slice("yomni.".length)}`] = 1;
  const ownPermissions = new Set(
    manifest.declarations?.provides?.permissions?.map((p) => p.id) ?? [],
  );
  if (
    manifest.declarations?.consumes?.slots?.some(
      (item) => typeof item.content.renderer === "string",
    ) ||
    manifest.declarations?.provides?.slots?.some(
      (slot) => slot.presentation || slot.kind.id === "yomni.ui.renderer",
    )
  )
    result["yomni.ui.named-slots"] = 1;
  if (manifest.declarations) result["yomni.plugin.declarations"] = 1;
  const workspaceModes =
    manifest.declarations?.consumes?.slots?.filter((entry) =>
      "slot" in entry.target
        ? entry.target.slot === WORKSPACE_MODE_SLOT
        : entry.target.kind === WORKSPACE_MODE_KIND,
    ) ?? [];
  if (workspaceModes.length) result["yomni.ui.workspace-mode"] = 1;
  if (workspaceModes.some((entry) => entry.content.sidebarSection === true))
    result["yomni.ui.workspace-mode.sidebar-section"] = 1;
  if (workspaceModes.some((entry) => entry.content.layout === "shared"))
    result["yomni.ui.workspace-mode.layout"] = 2;
  if (
    workspaceModes.some((entry) =>
      ["resolveConversation", "conversationSource"].some((field) =>
        Object.hasOwn(entry.content, field),
      ),
    )
  )
    result["yomni.ui.workspace-mode.conversation-routing"] = 1;
  if (
    manifest.declarations?.provides?.access?.some(
      (entry) =>
        entry.group !== undefined ||
        entry.tags !== undefined ||
        entry.effects !== undefined,
    )
  )
    result["yomni.plugin.declarations"] = 3;
  if (
    manifest.declarations?.consumes?.commands?.some(
      (c) => c.id === "yomni.fs.read" || c.id === "yomni.fs.write",
    )
  )
    result["yomni.plugin.files.commands"] = 1;
  for (const name of manifest.permissions ?? []) {
    if (ownPermissions.has(name)) continue;
    const capability = `yomni.permission.${name.slice("yomni.".length)}`;
    // Plugin-defined authority is supplied by the resolved provider graph,
    // rather than requiring every host build to know every plugin namespace.
    if (Object.hasOwn(HOST_CAPABILITIES, capability)) result[capability] = 1;
    else result["yomni.permissions.providers"] = 1;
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
    "declarativeUi",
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
  AgentPluginContext: ["yomni.context"],
  AgentPluginCapabilities: ["yomni.context"],
  DesktopPluginCapabilities: ["yomni.context"],
  WorkspacePluginCapabilities: ["yomni.context"],
  PluginContext: ["yomni.context"],
  PluginCatalogApi: ["yomni.context.catalog"],
  PluginCallPolicy: ["yomni.context.withCallPolicy"],
  ServiceCallerAuthority: ["yomni.services.callerAuthority"],
  PluginDelegationApi: ["yomni.context.delegation"],
  PluginDesktopWindowsApi: ["yomni.context.desktopWindows"],
  PluginHostWorkbenchApi: ["yomni.ui.workbench.hostRenderer"],
  PluginHostWorkbenchProps: ["yomni.ui.workbench.hostRenderer"],
  PluginHostEntryProps: ["yomni.extension.conversation.header.entry"],
  "PublicInteractionsApi.toast": ["yomni.toast"],
  "PublicInteractionsApi.message": ["yomni.message"],
  "PublicInteractionsApi.dialog": ["yomni.dialog"],
  "PublicInteractionsApi.picker": ["yomni.picker"],
  PublicTasksApi: ["yomni.tasks"],
  PluginTasksApi: ["yomni.tasks"],
  PluginLocalDataApi: ["yomni.context.localData"],
  WebPagesApi: ["yomni.context.webPages"],
  PluginPanelsApi: ["yomni.context.panels"],
  PluginConfigApi: ["yomni.context.config"],
  PluginPromptDocumentsApi: ["yomni.context.promptDocuments"],
};

/** Some value objects share one atomic capability rather than versioning every field. */
export const HOST_CAPABILITY_MEMBERS: Readonly<
  Record<string, readonly string[]>
> = {
  "PluginWorkspaceModeProps.section": ["yomni.ui.workspace-mode.sidebar-section"],
  "PluginWorkspaceModeProps.renderLayout": ["yomni.ui.workspace-mode.layout"],
  "PluginContext.tasks": ["yomni.tasks.start"],
  ...Object.fromEntries(
    ["title", "context", "scope", "signal", "run"].map((name) => [
      `PluginTaskStart.${name}`,
      ["yomni.tasks.start"],
    ]),
  ),
  "PluginTaskContext.invocation": ["yomni.tasks.start"],
  ...Object.fromEntries(
    ["list", "changes"].map((name) => [
      `PluginCatalogApi.${name}`,
      ["yomni.context.catalog"],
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
      ["yomni.services.callerAuthority"],
    ]),
  ),
  ...Object.fromEntries(
    ["permissionBudget", "readOnly"].map((name) => [
      `PluginCallPolicy.${name}`,
      ["yomni.context.withCallPolicy"],
    ]),
  ),
  "ServiceCallContext.callerAuthority": ["yomni.services.callerAuthority"],
  "PluginCatalogApi.revision": [
    "yomni.context.catalog",
    "yomni.context.catalog.revision",
  ],
  "ServiceCallContext.authorizationSignal": [
    "yomni.services.context.authorizationSignal",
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
