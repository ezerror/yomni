export { AGENT_RUNTIME_CONTRACT } from "@pal/contracts";
export { pal } from "./pal";
/** Build-entry plumbing; plugin authors import pal, never invoke this binder. */
export { bindPluginModule as __bindPluginModule } from "./pal-binding";
export { definePlugin } from "./registration";
export type { PluginRegistration, RegisteredCommand } from "./registration";
export type {
  PluginCommandExecution,
  PluginFrontendContext,
} from "@pal/contracts";
export type {
  ToolHookContribution,
  ToolHookRequest,
  ToolHookResult,
} from "@pal/contracts";
export {
  promptBlockKey,
  serializePromptDocument,
  PROMPT_GUIDANCE_HEADING,
  PROMPT_PROJECT_HEADING,
} from "@pal/contracts";
export type {
  PromptDocumentBlock,
  PromptDocumentEdit,
  PromptDocumentEditor,
  PluginPromptDocumentsApi,
} from "@pal/contracts";
export type { Attachment, AttachmentExtraction } from "@pal/contracts";
export type {
  PluginTerminalPort,
  TerminalAttachment,
  TerminalOutputEvent,
  TerminalExitEvent,
} from "@pal/contracts";
export type {
  RunChangedFile,
  RunChangesSummary,
  RunChangesContext,
  RunChangesCapture,
  RunChangesContribution,
} from "@pal/contracts";
export type {
  ComposerContribution,
  ComposerContributionDescriptor,
  ComposerContextReference,
  ComposerRequest,
  ComposerSearchResult,
  ComposerResolvedContext,
  ComposerEdit,
} from "@pal/contracts";
export type {
  ScheduledRunTarget,
  ScheduledRunResult,
  ScheduledRunSnapshot,
  ScheduledContextInput,
  ScheduledContextManifest,
  ScheduledTaskSource,
  ScheduledTaskWorkspace,
  ScheduledRoleOptions,
} from "@pal/contracts";
export type {
  DelegateDefinition,
  DelegationSource,
  DelegationSnapshot,
} from "@pal/contracts";
export { PROJECT_DATABASE_DRIVER_CONTRACT } from "@pal/contracts";
export type {
  ProjectDatabaseRequest,
  ProjectDatabaseResult,
} from "@pal/contracts";
export type {
  AgentRuntime,
  AgentRuntimeFactory,
  AgentRuntimeDependencies,
  AgentRunInvocation,
  AgentEvent,
  ModelAdapter,
  ModelRequest,
  ModelStreamEvent,
  AgentToolExecutor,
  RecoveryBudgetPort,
  AgentPluginContributions,
  AgentPluginContext,
} from "@pal/contracts";
export type {
  RevisionCommand,
  PluginRevision,
  RevisionPreview,
  RevisionFiles,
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
  HistoryCommand,
  HistoryConversationCatalog,
  HistoryConversationPage,
  CompletedRunObservation,
  ObservationServices,
  ContextContribution,
  ContextRequest,
  ContextSnippet,
  BackgroundTask,
  ToolPresentation,
  PluginLocalDataApi,
  PluginSettingsContribution,
  PluginSettingsDescriptor,
  PluginSettingsRequest,
  PluginConfigApi,
  PluginConfigField,
  PluginConfigSnapshot,
  PluginConfigValues,
  PluginFrontendApi,
  ConversationStageState,
  ConversationStagePresentation,
  WebPreviewApi,
  WebPreviewCommand,
  WebPreviewState,
  PluginSurfaceSnapshot,
  PluginSurfaceTheme,
  MetadataLocales,
  PluginUiContribution,
  PluginUiNode,
  PluginUiRequest,
  PluginUiView,
  PluginToolRendererProps,
  SkillDefinition,
  SkillContribution,
  PluginContext,
  PluginPanelsApi,
  PluginContributions,
  PluginCommandContribution,
  PluginCommandDescriptor,
  PluginManifest,
  PluginModule,
  PluginPermission,
  ToolContext,
  ToolContribution,
  ToolDefinition,
  TranslationContribution,
  ProjectOpenerContribution,
  PromptSection,
  PromptSectionContribution,
  PromptSectionRequest,
} from "@pal/contracts";

export type {
  WebPagesApi,
  WebPageCommand,
  WebPageInfo,
} from "@pal/contracts";

export { declaredTools, declaredTool } from "./declared";
export { readTarget } from "./paths";
export { webUrl } from "./net";
export { abortable } from "./abort";
export type {
  NotificationInput,
  NotificationRecord,
  NotificationTarget,
  NotificationInteraction,
  NotificationActionValues,
} from "@pal/contracts";

export type {
  PluginDesktopActivity,
  PluginDesktopWindowOptions,
  PluginDesktopWindow,
  PluginDesktopWindowsApi,
} from "@pal/contracts";

export { createPublicCapabilities } from "./public-capabilities";
export type { ProcessSnapshot, ProcessReadResult } from "@pal/contracts";
export type {
  PublicCapabilitiesApi,
  PublicInteractionsApi,
  PublicTasksApi,
  TaskContext,
  TaskSnapshot,
  TaskHandle,
} from "@pal/contracts";
