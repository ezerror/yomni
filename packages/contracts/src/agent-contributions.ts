import type {
  ToolContext,
  SessionDeletedEvent,
  CompletedRunObservation,
  ObservationServices,
  ContextContribution,
  PromptSectionContribution,
  SkillContribution,
  ToolContribution,
  PluginContext,
  PluginModule,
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
export interface AgentPluginCapabilities {
  readonly scheduling?: import("./plugin-scheduling").PluginSchedulingApi;
  readonly delegation?: import("./plugin-delegation").PluginDelegationApi;
  readonly models?: import("./plugin-models").PluginBackgroundModelsApi;
  /** Business resource ownership, independent of the plugin activation and RPC lease. */
  readonly resources?: {
    signal(context: Partial<ToolContext>): AbortSignal;
  };
  readonly promptDocuments?: import("./prompt-document").PluginPromptDocumentsApi;
  /** Managed execution belongs to the Agent domain, rather than plugin activation. */
  runBackground?(
    context: Omit<ToolContext, "signal"> & { readonly label?: string },
    task: (signal: AbortSignal) => Promise<void>,
  ): void;
}

/** Selected explicitly by plugins that consume the Agent domain adapter. */
export interface AgentPluginContext
  extends PluginContext,
    AgentPluginCapabilities {}
export type AgentPluginModule = PluginModule<AgentPluginContext>;
