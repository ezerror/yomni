export { AGENT_RUNTIME_CONTRACT } from "@modera/contracts";
export { pal } from "./pal";
/** Build-entry plumbing; plugin authors import pal, never invoke this binder. */
export { bindPluginModule as __bindPluginModule } from "./pal-binding";
export { definePlugin } from "./registration";
export type { PluginRegistration, RegisteredCommand } from "./registration";
export type {
  PluginCommandExecution,
  PluginFrontendContext,
} from "@modera/contracts";
export type {
  ToolHookContribution,
  ToolHookRequest,
  ToolHookResult,
} from "@modera/contracts";
export {
  promptBlockKey,
  serializePromptDocument,
  PROMPT_GUIDANCE_HEADING,
  PROMPT_PROJECT_HEADING,
} from "@modera/contracts";
export type {
  PromptDocumentBlock,
  PromptDocumentEdit,
  PromptDocumentEditor,
  PluginPromptDocumentsApi,
} from "@modera/contracts";
export type { Attachment, AttachmentExtraction } from "@modera/contracts";
export type {
  PluginTerminalPort,
  TerminalAttachment,
  TerminalOutputEvent,
  TerminalExitEvent,
} from "@modera/contracts";
export type {
  RunChangedFile,
  RunChangesSummary,
  RunChangesContext,
  RunChangesCapture,
  RunChangesContribution,
} from "@modera/contracts";
export type {
  ComposerContribution,
  ComposerContributionDescriptor,
  ComposerContextReference,
  ComposerRequest,
  ComposerSearchResult,
  ComposerResolvedContext,
  ComposerEdit,
} from "@modera/contracts";
export type {
  PluginNotification,
  PluginNotificationsApi,
} from "@modera/contracts";
export type {
  ScheduledRunTarget,
  ScheduledRunResult,
  ScheduledRunSnapshot,
  ScheduledContextInput,
  ScheduledContextManifest,
  ScheduledTaskSource,
  ScheduledTaskWorkspace,
  ScheduledRoleOptions,
  PluginSchedulingApi,
} from "@modera/contracts";
export type {
  DelegateDefinition,
  DelegationSource,
  DelegationSnapshot,
  PluginDelegationApi,
} from "@modera/contracts";
export { PROJECT_DATABASE_DRIVER_CONTRACT } from "@modera/contracts";
export type {
  ProjectDatabaseRequest,
  ProjectDatabaseResult,
} from "@modera/contracts";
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
} from "@modera/contracts";
export type {
  RevisionCommand,
  PluginRevisionsApi,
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
  PluginHistoryApi,
  CompletedRunObservation,
  ObservationServices,
  ContextContribution,
  ContextRequest,
  ContextSnippet,
  BackgroundTask,
  ToolPresentation,
  PluginLocalDataApi,
  PluginSettingsContext,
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
} from "@modera/contracts";

export type {
  WebPagesApi,
  WebPageCommand,
  WebPageInfo,
} from "@modera/contracts";

export { metric, chars, item } from "./presentation";
export { declaredTools, declaredTool } from "./declared";
export { readTarget } from "./paths";
export { publicAddress, webUrl, readWeb } from "./net";
export type { WebDocument } from "./net";
export { abortable } from "./abort";
export type {
  NotificationInput,
  NotificationRecord,
  NotificationTarget,
  NotificationInteraction,
  NotificationActionValues,
} from "@modera/contracts";

export type {
  PluginDesktopActivity,
  PluginDesktopWindowOptions,
  PluginDesktopWindow,
  PluginDesktopWindowsApi,
} from "@modera/contracts";

export { createPublicCapabilities } from "./public-capabilities";
export type { ProcessSnapshot, ProcessReadResult } from "@modera/contracts";
export type {
  PublicCapabilitiesApi,
  PublicInteractionsApi,
  PublicTasksApi,
  TaskContext,
  TaskSnapshot,
  TaskHandle,
} from "@modera/contracts";
