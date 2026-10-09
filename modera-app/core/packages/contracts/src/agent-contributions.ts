import type {
  ToolContext,
  SessionDeletedEvent,
  CompletedRunObservation,
  ObservationServices,
  ContextContribution,
  PromptSectionContribution,
  SkillContribution,
  ToolContribution,
} from "./plugins";
/** Optional Agent domain contributions. Installed by the Agent host adapter, not the generic substrate. */
export interface AgentPluginContributions {
  /** The runtime provider publishes its default policy for inspection. */
  readonly promptPolicy?: { readonly id: string; readonly text: string };
  /** Privileged, source-addressed user overrides. Requires prompts.write. */
  readonly promptEditor?: import("./prompt-document").PromptDocumentEditor;
  /** Read-only queue timing metadata, scoped by the host; requires runs.observe. */
  readonly observationSchedule?: (
    items: readonly { projectId: string; queuedAt: number; checkAt?: number }[],
  ) => void;
  readonly validateSkillSource?: (
    reference: string,
    context: ToolContext,
  ) => Promise<boolean>;
  /** Idempotent cleanup delivered after a durable conversation tombstone. Requires runs.observe. */
  readonly sessionDeleted?: (
    event: SessionDeletedEvent,
    signal: AbortSignal,
  ) => Promise<void>;
  readonly runCompleted?: (
    event: CompletedRunObservation,
    services: ObservationServices,
  ) => Promise<void>;
  readonly contextProviders?: readonly ContextContribution[];
  readonly promptSections?: readonly PromptSectionContribution[];
  readonly skills?: readonly SkillContribution[];
  readonly tools?: readonly ToolContribution[];
}
export interface AgentPluginContext {
  readonly promptDocuments?: import("./prompt-document").PluginPromptDocumentsApi;
  readonly delegation?: import("./plugin-delegation").PluginDelegationApi;
  requestObservation?(
    context: ToolContext,
    selection: import("./models").ModelSelection,
  ): Promise<void>;
  readonly history?: import("./plugin-history").PluginHistoryApi;
}
