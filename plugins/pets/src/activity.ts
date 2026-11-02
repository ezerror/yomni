import type { RunEvent } from "@anypal/contracts/run-execution";
import type { ConversationWorkflowRun } from "@anypal/contracts/conversation-workflow";
export type PetActivity = "idle" | "running" | "waiting" | "failed" | "review";
export type PetRunSnapshot = Pick<
  ConversationWorkflowRun,
  "runId" | "status" | "awaitingInput"
>;
/** The pet owns its display policy; no run text or identifiers reach the desktop document. */
export class PetRunActivity {
  private readonly runs = new Map<string, Set<string>>();
  private terminal: PetActivity = "idle";
  get state(): PetActivity {
    if ([...this.runs.values()].some((inputs) => inputs.size)) return "waiting";
    return this.runs.size ? "running" : this.terminal;
  }
  reset(): PetActivity {
    this.runs.clear();
    this.terminal = "idle";
    return this.state;
  }
  seed(snapshots: readonly PetRunSnapshot[]): PetActivity {
    this.reset();
    for (const run of snapshots)
      if (
        ["starting", "running", "pause-requested", "paused"].includes(
          run.status,
        )
      )
        this.runs.set(run.runId, new Set(run.awaitingInput ?? []));
    return this.state;
  }
  accept(event: RunEvent): PetActivity {
    if (event.type === "run.started") {
      this.runs.set(event.runId, new Set());
      this.terminal = "idle";
    } else if (event.type === "run.input.wait") {
      const inputs = this.runs.get(event.runId);
      if (event.waiting) inputs?.add(event.toolCallId);
      else inputs?.delete(event.toolCallId);
    } else if (
      ["run.completed", "run.failed", "run.cancelled"].includes(event.type)
    ) {
      this.runs.delete(event.runId);
      this.terminal =
        event.type === "run.failed"
          ? "failed"
          : event.type === "run.completed"
            ? "review"
            : "idle";
    }
    return this.state;
  }
}
