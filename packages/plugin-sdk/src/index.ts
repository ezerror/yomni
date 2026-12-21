export { createScopedReadCache, type CacheScope } from "./scoped-read-cache";
export * from "./diagnostics";
export { yomni } from "./yomni";
/** Build-entry plumbing; plugin authors import yomni, never invoke this binder. */
export { bindPluginModule as __bindPluginModule } from "./yomni-binding";
export { definePlugin } from "./registration";
export type { PluginRegistration, RegisteredCommand } from "./registration";
export type {
  PluginCommandExecution,
  PluginFrontendContext,
} from "@yomni/contracts/plugin";
export type {
  ServiceContract,
  ServiceBinding,
  ServiceBindings,
  PluginService,
  PluginServiceMethod,
  PluginServiceEvent,
  PluginServiceRequirement,
  ServiceHandle,
  ServiceCallScope,
  ServiceCallContext,
  PluginSettingsContribution,
  PluginSettingsDescriptor,
  PluginSettingsRequest,
  PluginConfigApi,
  PluginConfigField,
  PluginConfigSnapshot,
  PluginConfigValues,
  PluginActivationMode,
  PluginFrontendApi,
  MetadataLocales,
  PluginUiContribution,
  PluginUiRenderer,
  PluginUiNode,
  PluginUiRequest,
  PluginUiView,
  PluginContext,
  PluginContributions,
  PluginCommandContribution,
  PluginCommandDescriptor,
  PluginManifest,
  PluginModule,
  PluginPermission,
  TranslationContribution,
} from "@yomni/contracts/plugin";
export { webUrl } from "./net";
export { abortable } from "./abort";
export { assertServiceCallPermissions } from "./service-authority";
export { createPublicCapabilities } from "./public-capabilities";
export type {
  PublicCapabilitiesApi,
  PublicInteractionsApi,
  PublicTasksApi,
  TaskContext,
  TaskSnapshot,
  TaskHandle,
  PluginTasksApi,
  PluginTaskStart,
  PluginTaskContext,
} from "@yomni/contracts/plugin";
export type {
  PluginLifetime,
  PluginCallContext,
  PluginCallRequest,
} from "@yomni/contracts/plugin";
export type {
  ResourcePhase,
  ResourceDrainOptions,
  PluginFinalizationLease,
} from "@yomni/contracts/plugin";

export * from "./browser-annotations";

export * from "./composer-attachments";
