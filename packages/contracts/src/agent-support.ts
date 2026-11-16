import type {
  CompletedRunObservation,
  ContextRequest,
  ContextSnippet,
  PluginPermission,
  PromptSection,
  PromptSectionRequest,
  ServiceBinding,
} from "./plugins";
import type {
  PromptHookRequest,
  RunFinishedHookEvent,
  SessionCreatedHookEvent,
} from "./run-hooks";
import type { PromptDocumentBlock } from "./prompt-document";
import type { RunChangesContext, RunChangesSummary } from "./run-changes";
import type { SessionDeletedEvent } from "./plugins";

const service = (contract: string) => ({ contract, apiVersion: 1 }) as const;
export const AGENT_SUPPORT_CONTEXT_CONTRACT = service(
  "yomni.agent-support.context",
);
export const AGENT_SUPPORT_PROMPTS_CONTRACT = service(
  "yomni.agent-support.prompts",
);
export const AGENT_SUPPORT_HOOKS_CONTRACT = service("yomni.agent-support.hooks");
export const AGENT_SUPPORT_LIFECYCLE_CONTRACT = service(
  "yomni.agent-support.lifecycle",
);
export const AGENT_SUPPORT_CHANGES_CONTRACT = service(
  "yomni.agent-support.changes",
);
export const AGENT_SUPPORT_CLEANUP_CATALOG_CONTRACT = service(
  "yomni.agent-support.cleanup-catalog",
);
export const AGENT_SUPPORT_CLEANUPS_CONTRACT = service(
  "yomni.agent-support.cleanups",
);
export const AGENT_SUPPORT_OBSERVATIONS_CONTRACT = service(
  "yomni.agent-support.observations",
);
export const AGENT_SUPPORT_WORKSPACE_CONTRACT = service(
  "yomni.agent-support.workspace-preparation",
);

/** Ordinary provider services, discovered by contract without loading unrelated plugins. */
export const AGENT_SUPPORT_PROVIDER_CONTRACTS = {
  context: service("yomni.agent-support.context-provider"),
  prompts: service("yomni.agent-support.prompt-provider"),
  promptEditor: service("yomni.agent-support.prompt-editor-provider"),
  hooks: service("yomni.agent-support.prompt-hook-provider"),
  lifecycle: service("yomni.agent-support.lifecycle-provider"),
  changes: service("yomni.agent-support.change-provider"),
  cleanups: service("yomni.agent-support.cleanup-provider"),
  observations: service("yomni.agent-support.observation-provider"),
  workspace: service("yomni.agent-support.workspace-preparation-provider"),
} as const;
export type AgentSupportProviderKind =
  keyof typeof AGENT_SUPPORT_PROVIDER_CONTRACTS;
export const agentSupportProviderServiceId = (
  owner: string,
  kind: AgentSupportProviderKind,
): string => `${owner}.agent-support.${kind}`;

export const AGENT_SUPPORT_PERMISSIONS = {
  read: "yomni.agent-support.read",
  observe: "yomni.agent-support.observe",
  intercept: "yomni.agent-support.intercept",
  manage: "yomni.agent-support.manage",
} as const satisfies Readonly<Record<string, PluginPermission>>;

type OptionalProject<T> = Omit<T, "signal" | "projectId"> & {
  readonly projectId?: string;
};
export type AgentSupportContextRequest = Omit<
  ContextRequest,
  "signal" | "toolVersions"
>;
export type AgentSupportPromptRequest = Omit<PromptSectionRequest, "signal">;
export type AgentSupportPromptSection = PromptSection & {
  readonly owner: string;
};
export type AgentSupportPromptHookRequest = OptionalProject<PromptHookRequest>;
export type AgentSupportSessionCreated =
  OptionalProject<SessionCreatedHookEvent>;
export type AgentSupportRunFinished = OptionalProject<RunFinishedHookEvent>;
export type AgentSupportChangesContext = Omit<
  OptionalProject<RunChangesContext>,
  "command" | "lifetimeSignal"
>;
export type AgentSupportSessionDeleted = Omit<
  SessionDeletedEvent,
  "projectId"
> & { readonly projectId?: string };
export type AgentSupportObservation = Omit<
  CompletedRunObservation,
  "projectId"
> & { readonly projectId?: string };
export type AgentSupportPromptDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: string };
export interface AgentSupportObservationGeneration {
  readonly binding: ServiceBinding;
  readonly token: string;
}
export interface AgentSupportSchedule {
  readonly projectId?: string;
  readonly queuedAt: number;
  readonly checkAt?: number;
}
export interface AgentSupportWorkspaceContext {
  readonly projectId?: string;
  readonly sessionId: string;
  readonly runId: string;
  readonly workspacePath?: string;
}
export interface AgentSupportWorkspacePlan {
  readonly id: string;
  readonly title: string;
  readonly completedTitle: string;
}
export type AgentSupportWorkspaceEvent =
  | {
      readonly type: "progress";
      readonly label: string;
      readonly detail?: string;
    }
  | {
      readonly type: "result";
      readonly resourceId: string;
      readonly path: string;
    };

/** Data-only consumer surface. Each permission group can have an independent provider. */
export interface AgentSupportOperations {
  /** Original published policies and guidance, before editors apply overrides. */
  inspectPromptDocuments(): Promise<readonly PromptDocumentBlock[]>;
  collectContext(
    request: AgentSupportContextRequest,
  ): Promise<readonly ContextSnippet[]>;
  collectPromptSections(
    request: AgentSupportPromptRequest,
  ): Promise<readonly AgentSupportPromptSection[]>;
  transformPromptDocument(
    blocks: readonly PromptDocumentBlock[],
    request: AgentSupportPromptRequest,
  ): Promise<readonly PromptDocumentBlock[] | undefined>;
  beforePrompt(
    request: AgentSupportPromptHookRequest,
  ): Promise<AgentSupportPromptDecision>;
  sessionCreated(event: AgentSupportSessionCreated): Promise<void>;
  runFinished(event: AgentSupportRunFinished): Promise<void>;
  beginChanges(
    request: AgentSupportChangesContext,
  ): Promise<{ readonly id: string }>;
  finishChanges(id: string): Promise<readonly RunChangesSummary[]>;
  disposeChanges(id: string): Promise<void>;
  cleanupOwners(): Promise<readonly string[]>;
  pendingCleanupOwners(): Promise<readonly string[]>;
  setPendingCleanups(owners: readonly string[]): Promise<void>;
  deliverCleanup(
    owner: string,
    event: AgentSupportSessionDeleted,
  ): Promise<boolean>;
  observationOwners(projectId?: string): Promise<readonly string[]>;
  deliverObservation(
    owner: string,
    event: AgentSupportObservation,
    generation: AgentSupportObservationGeneration,
  ): Promise<"done" | "retry">;
  scheduleObservations(items: readonly AgentSupportSchedule[]): Promise<void>;
  workspacePlan(
    request: AgentSupportWorkspaceContext,
  ): Promise<AgentSupportWorkspacePlan | undefined>;
  prepareWorkspace(
    id: string,
    request: AgentSupportWorkspaceContext,
  ): AsyncIterableIterator<AgentSupportWorkspaceEvent>;
}
