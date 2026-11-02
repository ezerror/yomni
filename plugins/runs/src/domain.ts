export * from "@anypal/contracts";
export type {
  ConversationWorkflowSnapshot as Conversation,
  ConversationWorkflowRun as RunSnapshot,
} from "@anypal/contracts/conversation-workflow";
import type * as Legacy from "@anypal/contracts";
export type StartRunInput =
  import("@anypal/contracts/run-execution").RunExecutionInput;
export type ScheduledRunTarget =
  import("@anypal/contracts/run-execution").RunExecutionTarget;
export type CompletedRunObservation = Omit<
  Legacy.CompletedRunObservation,
  "projectId"
> & { readonly projectId?: string | undefined };
export type SessionDeletedEvent = Omit<
  Legacy.SessionDeletedEvent,
  "projectId"
> & { readonly projectId?: string | undefined };
export type PromptHookRequest = Omit<Legacy.PromptHookRequest, "projectId"> & {
  readonly projectId?: string | undefined;
};
export type RunFinishedHookEvent = Omit<
  Legacy.RunFinishedHookEvent,
  "projectId"
> & { readonly projectId?: string | undefined };
export type RunChangesContext = Omit<Legacy.RunChangesContext, "projectId"> & {
  readonly projectId?: string | undefined;
};
export type BeginRunChanges = (
  context: RunChangesContext,
) => Promise<{
  finish(): Promise<readonly Legacy.RunChangesSummary[]>;
  dispose(): void | Promise<void>;
}>;
