import type { ModelSelection, StartedRun } from "./models";
import type { ToolContext } from "./plugins";

/** Persistable target captured from a live host-bound tool call. */
export interface ScheduledRunTarget {
  readonly projectId: string;
  readonly sessionId: string;
  readonly selection: ModelSelection;
}
export interface PluginSchedulingApi {
  capture(context: ToolContext): Promise<ScheduledRunTarget>;
  /** Starts through the regular run/approval pipeline; fails if disabled or busy. */
  start(target: ScheduledRunTarget, prompt: string, signal: AbortSignal): Promise<StartedRun>;
}
