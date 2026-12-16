// Only work before the first submit call can be abandoned as definitely unsent.
export const SEND_PREPARATION_MS = 30_000;

export class UnsentMessage extends Error {
  constructor(readonly reason: "stopped" | "timeout") {
    super("Message preparation " + reason);
  }
}

export class SendPreparation {
  private ended = false;
  private reason?: UnsentMessage;
  private interrupt!: (reason: UnsentMessage) => void;
  private readonly interruption = new Promise<UnsentMessage>((resolve) => {
    this.interrupt = resolve;
  });
  private readonly timer = setTimeout(() => this.stop("timeout"), SEND_PREPARATION_MS);

  stop(reason: UnsentMessage["reason"] = "stopped"): boolean {
    if (this.ended) return false;
    this.reason = new UnsentMessage(reason);
    this.dispose();
    this.interrupt(this.reason);
    return true;
  }

  async wait<T>(task: Promise<T>): Promise<T> {
    const result = await Promise.race([
      task,
      this.interruption.then((reason): never => { throw reason; }),
    ]);
    // Cancellation can coincide with completion of the final read.
    if (this.reason) throw this.reason;
    return result;
  }

  forward() {
    if (this.reason) throw this.reason;
    this.dispose();
  }

  dispose() {
    this.ended = true;
    clearTimeout(this.timer);
  }
}
