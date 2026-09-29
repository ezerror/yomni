import type { ModelSelection, RunId, SessionId } from "@modera/contracts";

export interface ActiveRun {
  readonly selection: ModelSelection;
  readonly external: boolean;
  readonly profileId: string;
  readonly model: string;
  readonly projectId: string;
  readonly sessionId: SessionId;
  readonly controller: AbortController;
  acceptingInput: boolean;
}

/** Owns ephemeral run identity, session reservations and execution handles. */
export class RunRegistry {
  private readonly active = new Map<RunId, ActiveRun>();
  private readonly starting = new Map<SessionId, symbol>();
  private readonly executions = new Map<RunId, Promise<void>>();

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
    return [...this.active.entries()].find(
      ([, run]) => run.sessionId === sessionId,
    );
  }

  hasActiveSession(sessionId: SessionId): boolean {
    return this.getForSession(sessionId) !== undefined;
  }

  activate(runId: RunId, run: ActiveRun): void {
    this.active.set(runId, run);
  }

  deactivate(runId: RunId): void {
    this.active.delete(runId);
    this.executions.delete(runId);
  }

  execution(runId: RunId): Promise<void> | undefined {
    return this.executions.get(runId);
  }

  trackExecution(runId: RunId, execution: Promise<void>): void {
    this.executions.set(runId, execution);
    void execution.finally(() => {
      if (this.executions.get(runId) === execution)
        this.executions.delete(runId);
    });
  }

  cancel(runId: RunId): boolean {
    const run = this.active.get(runId);
    if (!run) return false;
    run.controller.abort();
    return true;
  }

  cancelSession(sessionId: SessionId): void {
    for (const run of this.active.values())
      if (run.sessionId === sessionId) run.controller.abort();
  }

  cancelAll(): void {
    for (const run of this.active.values()) run.controller.abort();
  }
}
