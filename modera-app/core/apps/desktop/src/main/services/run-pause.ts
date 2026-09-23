export type RunPauseState = "running" | "requested" | "paused";

/** Cooperative suspension: never interrupts an in-flight model request or tool. */
export class RunPause {
  private state: RunPauseState = "running";
  private release: (() => void) | undefined;
  constructor(
    private readonly changed: (state: RunPauseState) => Promise<void>,
  ) {}

  async request(): Promise<void> {
    if (this.state !== "running") return;
    this.state = "requested";
    await this.changed("requested");
  }

  async resume(): Promise<void> {
    if (this.state === "running") return;
    this.state = "running";
    this.release?.();
    await this.changed("running");
  }

  async wait(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    while (this.state !== "running") {
      this.state = "paused";
      let abort!: () => void;
      const resumed = new Promise<void>((resolve, reject) => {
        this.release = resolve;
        abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
      });
      // Install a rejection handler before awaiting the journal write.
      void resumed.catch(() => {});
      try {
        await this.changed("paused");
        await resumed;
        signal.throwIfAborted();
      } finally {
        signal.removeEventListener("abort", abort);
        this.release = undefined;
      }
    }
  }
}
