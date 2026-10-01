import type { ModelSelection, StartedRun } from "./models";
import type { ToolContext } from "./plugins";

/** Persistable target captured from a live host-bound tool call. */
export interface ScheduledRunTarget {
  readonly projectId: string;
  readonly sessionId: string;
  readonly selection: ModelSelection;
  /** Independent execution may be authorized by the project where the user created the task.
   * Never grants access to that project's directory or to a different project's scope. */
  readonly authorizationProjectId?: string;
}
export interface PluginSchedulingApi {
  /** Bounded metadata for a user-created schedule; never includes message bodies or credentials. */
  options?(projectId: string): Promise<{ projects?: readonly { id: string; name: string }[]; conversations: readonly { id: string; title: string }[]; models: readonly { profileId: string; name: string; models: readonly string[]; efforts?: Readonly<Record<string, readonly ModelSelection["reasoningEffort"][]>> }[] }>;
  /** Allocate a task-owned conversation, or validate and reuse its previous conversation. */
  prepare?(target: ScheduledRunTarget, title: string, fresh: boolean, source?: { taskId: string; workbenchId: string; owner?: string }): Promise<ScheduledRunTarget>;
  /** Validate a model/space; an empty sessionId leaves conversation allocation until execution. */
  target?(projectId: string, sessionId: string, selection: ModelSelection, authorizationProjectId?: string): Promise<ScheduledRunTarget>;
  inspect(
    target: ScheduledRunTarget,
    runId?: string,
  ): Promise<{
    busy: boolean;
    outcome:
      | "running"
      | "completed"
      | "cancelled"
      | "failed"
      | "interrupted"
      | "unknown";
  }>;
  capture(context: ToolContext): Promise<ScheduledRunTarget>;
  /** Starts through the regular run/approval pipeline; fails if disabled or busy. */
  start(
    target: ScheduledRunTarget,
    prompt: string,
    signal: AbortSignal,
  ): Promise<StartedRun>;
}
