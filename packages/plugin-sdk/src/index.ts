export { AGENT_RUNTIME_CONTRACT } from "@anypal/contracts";
export { pal } from "./pal";
/** Build-entry plumbing; plugin authors import pal, never invoke this binder. */
export { bindPluginModule as __bindPluginModule } from "./pal-binding";
export { definePlugin } from "./registration";
export type { PluginRegistration, RegisteredCommand } from "./registration";
export type {
  PluginCommandExecution,
  PluginFrontendContext,
} from "@anypal/contracts";
export type {
  ToolHookContribution,
  ToolHookRequest,
  ToolHookResult,
} from "@anypal/contracts";
export type {
  RunHookContribution,
  PromptHookRequest,
  SessionCreatedHookEvent,
  RunFinishedHookEvent,
} from "@anypal/contracts";
export {
  promptBlockKey,
  serializePromptDocument,
  PROMPT_GUIDANCE_HEADING,
  PROMPT_PROJECT_HEADING,
} from "@anypal/contracts";
export type {
  PromptDocumentBlock,
  PromptDocumentEdit,
  PromptDocumentEditor,
  PluginPromptDocumentsApi,
} from "@anypal/contracts";
export type {
  Attachment,
  AttachmentExtraction,
  AttachmentContentInput,
  AttachmentContentResult,
} from "@anypal/contracts";
export {
  ATTACHMENT_DOCUMENT_CAPABILITY,
  ATTACHMENT_AUDIO_CAPABILITY,
} from "@anypal/contracts";
export type {
  PluginTerminalPort,
  TerminalAttachment,
  TerminalOutputEvent,
  TerminalExitEvent,
} from "@anypal/contracts";
export type {
  RunChangedFile,
  RunChangesSummary,
  RunChangesContext,
  RunChangesCapture,
  RunChangesContribution,
} from "@anypal/contracts";
export type {
  ComposerContribution,
  ComposerContributionDescriptor,
  ComposerContextReference,
  ComposerRequest,
  ComposerSearchResult,
  ComposerResolvedContext,
  ComposerEdit,
} from "@anypal/contracts";
export type {
  ScheduledRunTarget,
  ScheduledRunOptions,
  ScheduledRunResult,
  ScheduledRunSnapshot,
  ScheduledContextInput,
  ScheduledContextManifest,
  ScheduledTaskSource,
  TaskSourcePresentation,
  ScheduledTaskWorkspace,
  ScheduledRoleOptions,
} from "@anypal/contracts";
export type {
  DelegateDefinition,
  DelegationSource,
  DelegationSnapshot,
} from "@anypal/contracts";
export { PROJECT_DATABASE_DRIVER_CONTRACT } from "@anypal/contracts";
export type {
  ProjectDatabaseRequest,
  ProjectDatabaseResult,
} from "@anypal/contracts";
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
} from "@anypal/contracts";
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
} from "@anypal/contracts";

export type {
  WebPagesApi,
  WebPageCommand,
  WebPageInfo,
} from "@anypal/contracts";

export { declaredTools, declaredTool } from "./declared";
export type { ConnectorDefinition, ConnectorField } from "@anypal/contracts";
export { readTarget } from "./paths";
export { webUrl } from "./net";
export { abortable } from "./abort";
export type {
  NotificationInput,
  NotificationRecord,
  NotificationTarget,
  NotificationInteraction,
  NotificationActionValues,
} from "@anypal/contracts";

export type {
  PluginDesktopActivity,
  PluginDesktopWindowOptions,
  PluginDesktopWindow,
  PluginDesktopWindowsApi,
} from "@anypal/contracts";

export { createPublicCapabilities } from "./public-capabilities";
export type { ProcessSnapshot, ProcessReadResult } from "@anypal/contracts";
export type {
  PublicCapabilitiesApi,
  PublicInteractionsApi,
  PublicTasksApi,
  TaskContext,
  TaskSnapshot,
  TaskHandle,
} from "@anypal/contracts";

export type {
  PluginLifetime,
  PluginCallContext,
  PluginCallRequest,
} from "@anypal/contracts";
