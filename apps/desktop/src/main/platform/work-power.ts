import type {
  WorkPowerMode,
  WorkPowerStatus,
} from "@yomni/contracts/platform-window";
import type { ConversationWorkflowRun } from "@yomni/contracts/conversation-workflow";
import type { ToolApprovalRequest } from "@yomni/contracts/mcp";

export type WorkPowerSupply = "ac" | "battery" | "unknown";

interface PowerBlocker {
  start(type: "prevent-app-suspension"): number;
  stop(id: number): unknown;
}

/** A single main-process request represents the application's current work. */
export class WorkPower {
  private readonly listeners = new Set<(status: WorkPowerStatus) => void>();

  status(): WorkPowerStatus {
    return { mode: this.mode, active: this.blockerId !== undefined };
  }

  subscribe(listener: (status: WorkPowerStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private blockerId: number | undefined;
  private working = false;
  private mode: WorkPowerMode = "whenPluggedIn";
  private supply: WorkPowerSupply = "unknown";
  private closed = false;

  constructor(private readonly blocker: PowerBlocker) {}

  setMode(mode: WorkPowerMode): void {
    const changed = this.mode !== mode;
    this.mode = mode;
    this.update(changed);
  }

  setSupply(supply: WorkPowerSupply): void {
    this.supply = supply;
    this.update();
  }

  setWorking(working: boolean): void {
    this.working = working;
    this.update();
  }

  close(): void {
    this.closed = true;
    this.update();
  }

  private update(modeChanged = false): void {
    const wasActive = this.blockerId !== undefined;
    const needed =
      !this.closed &&
      this.working &&
      (this.mode === "always" ||
        (this.mode === "whenPluggedIn" && this.supply === "ac"));
    if (needed && this.blockerId === undefined) {
      try {
        this.blockerId = this.blocker.start("prevent-app-suspension");
      } catch (error) {
        console.warn("Unable to prevent idle sleep for agent work", error);
      }
    } else if (!needed && this.blockerId !== undefined) {
      try {
        this.blocker.stop(this.blockerId);
        this.blockerId = undefined;
      } catch (error) {
        console.warn("Unable to release agent work power request", error);
      }
    }
    const status = this.status();
    if (modeChanged || status.active !== wasActive)
      for (const listener of this.listeners) listener(status);
  }
}

/** Inputs are the live snapshots of runs owned by this app, not remote agent histories. */
export function hasLocalAgentWork(
  runs: readonly ConversationWorkflowRun[],
  approvals: readonly Pick<
    ToolApprovalRequest,
    "runId" | "sessionId" | "call"
  >[],
): boolean {
  return runs.some((run) => {
    if (run.eventSequence === undefined) return false;
    if (run.status !== "starting" && run.status !== "running") return false;
    if (run.awaitingChildren) return false;
    const waiting = new Set(run.awaitingInput ?? []);
    for (const approval of approvals) {
      if (approval.runId === run.runId && approval.sessionId === run.sessionId)
        waiting.add(approval.call.id);
    }
    if (!waiting.size) return true;
    const finished = new Set(
      run.toolResults?.map((result) => result.toolCallId),
    );
    // One pending prompt does not stop a concurrent tool that is still working.
    return run.toolCalls?.some(
      (call) => !waiting.has(call.id) && !finished.has(call.id),
    );
  });
}
