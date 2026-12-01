import type {
  WorkPowerPreferences,
  WorkPowerState,
} from "@yomni/contracts/platform-window";
import type { ConversationWorkflowRun } from "@yomni/contracts/conversation-workflow";
import type { ToolApprovalRequest } from "@yomni/contracts/mcp";

export type WorkPowerSupply = "ac" | "battery" | "unknown";

interface PowerBlocker {
  start(type: "prevent-display-sleep"): number;
  stop(id: number): unknown;
}

/** The application holds at most one system wake request. */
export class WorkPower {
  private readonly listeners = new Set<(state: WorkPowerState) => void>();

  state(): WorkPowerState {
    return {
      ...this.preferences,
      active: this.blockerId !== undefined,
    };
  }

  subscribe(listener: (state: WorkPowerState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private blockerId: number | undefined;
  private working = false;
  private preferences: WorkPowerPreferences = {
    policy: "agent",
    agentOnAcOnly: true,
  };
  private supply: WorkPowerSupply = "unknown";
  private closed = false;

  constructor(private readonly blocker: PowerBlocker) {}

  setPreferences(preferences: WorkPowerPreferences): void {
    const changed =
      this.preferences.policy !== preferences.policy ||
      this.preferences.agentOnAcOnly !== preferences.agentOnAcOnly;
    this.preferences = preferences;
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

  private update(preferencesChanged = false): void {
    const wasActive = this.blockerId !== undefined;
    const { policy, agentOnAcOnly } = this.preferences;
    const needed =
      !this.closed &&
      (policy === "on" ||
        (policy === "agent" &&
          this.working &&
          (!agentOnAcOnly || this.supply === "ac")));
    if (needed && this.blockerId === undefined) {
      try {
        this.blockerId = this.blocker.start("prevent-display-sleep");
      } catch (error) {
        console.warn("Unable to prevent idle sleep", error);
      }
    } else if (!needed && this.blockerId !== undefined) {
      try {
        this.blocker.stop(this.blockerId);
        this.blockerId = undefined;
      } catch (error) {
        console.warn("Unable to release the power request", error);
      }
    }
    const state = this.state();
    if (preferencesChanged || state.active !== wasActive)
      for (const listener of this.listeners) listener(state);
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
