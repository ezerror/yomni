import type { ModelSelection, RunId, SessionId } from "./domain";

export interface ActiveRun {
  /** Stays in memory and expires with the run, including on cancellation. */
  readonly turnBinding?: import("./domain").ConversationExecutionBinding;
  readonly selection: ModelSelection;
  readonly external: boolean;
  readonly profileId: string;
  readonly model: string;
  readonly projectId?: string | undefined;
  readonly sessionId: SessionId;
  readonly controller: AbortController;
  acceptingInput: boolean;
  waitingForInput?: Set<string>;
}

/** Owns ephemeral run identity, session reservations and execution handles. */
export class RunRegistry {
  private readonly active = new Map<RunId, ActiveRun>();
  private readonly sessionRuns = new Map<SessionId, RunId>();
  private readonly starting = new Map<SessionId, symbol>();
  private readonly executions = new Map<RunId, Promise<void>>();
  private readonly settling = new Set<Promise<void>>();

  hasUnsettledWork(): boolean {
    return (
      this.starting.size > 0 || this.active.size > 0 || this.executions.size > 0
    );
  }

  isStarting(sessionId: SessionId): boolean {
    return this.starting.has(sessionId);
  }

  reserve(sessionId: SessionId, reason: string): symbol | undefined {
    if (this.starting.has(sessionId)) return undefined;
    const token = Symbol(reason);
    this.starting.set(sessionId, token);
    return token;
  }

  ownsReservation(sessionId: SessionId, token: symbol): boolean {
    return this.starting.get(sessionId) === token;
  }

  release(sessionId: SessionId, token: symbol): void {
    if (this.ownsReservation(sessionId, token)) this.starting.delete(sessionId);
  }

  get(runId: RunId): ActiveRun | undefined {
    return this.active.get(runId);
  }

  getForSession(sessionId: SessionId): [RunId, ActiveRun] | undefined {
    const runId = this.sessionRuns.get(sessionId);
    if (!runId) return undefined;
    const run = this.active.get(runId);
    return run ? [runId, run] : undefined;
  }

  hasActiveSession(sessionId: SessionId): boolean {
    return this.sessionRuns.has(sessionId);
  }

  activate(runId: RunId, run: ActiveRun): void {
    const existing = this.sessionRuns.get(run.sessionId);
    if (existing && existing !== runId)
      throw new Error("当前对话已有任务仍在执行");
    const previous = this.active.get(runId);
    if (previous && previous.sessionId !== run.sessionId)
      throw new Error("Run identity already belongs to another session");
    this.active.set(runId, run);
    this.sessionRuns.set(run.sessionId, runId);
  }

  deactivate(runId: RunId): void {
    const run = this.active.get(runId);
    if (run && this.sessionRuns.get(run.sessionId) === runId)
      this.sessionRuns.delete(run.sessionId);
    this.active.delete(runId);
    this.executions.delete(runId);
  }

  execution(runId: RunId): Promise<void> | undefined {
    return this.executions.get(runId);
  }

  trackExecution(runId: RunId, execution: Promise<void>): void {
    this.executions.set(runId, execution);
    this.settling.add(execution);
    const settled = () => {
      this.settling.delete(execution);
      if (this.executions.get(runId) === execution)
        this.executions.delete(runId);
    };
    void execution.then(settled, settled);
  }

  async settle(): Promise<void> {
    while (this.settling.size) await Promise.allSettled([...this.settling]);
  }

  cancel(runId: RunId): boolean {
    const run = this.active.get(runId);
    if (!run) return false;
    run.controller.abort();
    return true;
  }

  cancelSession(sessionId: SessionId): void {
    const run = this.getForSession(sessionId)?.[1];
    run?.controller.abort();
  }

  cancelAll(reason?: unknown): void {
    for (const run of this.active.values()) run.controller.abort(reason);
  }
}
