import type { ModelInferenceRetry } from "@anypal/contracts/model-inference";
export interface RetryCheckpoint {
  readonly event: ModelInferenceRetry;
  grant(): void;
}
/** Exactly one pending retry. The consumer's next pull, never a producer prefetch, grants it. */
export class RetryGate {
  private used = 0;
  private waiting: ((value: RetryCheckpoint) => void) | undefined;
  private queued: RetryCheckpoint | undefined;
  private settle: ((value: boolean) => void) | undefined;
  constructor(
    private readonly signal: AbortSignal,
    private readonly limit = 5,
  ) {
    signal.addEventListener("abort", this.close, { once: true });
  }
  request = (reason: ModelInferenceRetry["reason"]): Promise<boolean> => {
    this.signal.throwIfAborted();
    if (this.used >= this.limit) return Promise.resolve(false);
    if (this.settle) throw new Error("Overlapping transport retry checkpoints");
    return new Promise((resolve) => {
      this.settle = resolve;
      const checkpoint: RetryCheckpoint = {
        event: { type: "transport-retry", attempt: ++this.used, reason },
        grant: () => {
          if (this.signal.aborted) {
            this.close();
            return;
          }
          this.settle?.(true);
          this.settle = undefined;
        },
      };
      if (this.waiting) {
        const waiter = this.waiting;
        this.waiting = undefined;
        waiter(checkpoint);
      } else this.queued = checkpoint;
    });
  };
  next(): Promise<RetryCheckpoint> {
    if (this.queued) {
      const value = this.queued;
      this.queued = undefined;
      return Promise.resolve(value);
    }
    return new Promise((resolve) => {
      this.waiting = resolve;
    });
  }
  close = (): void => {
    this.settle?.(false);
    this.settle = undefined;
    this.signal.removeEventListener("abort", this.close);
    this.queued = undefined;
    this.waiting = undefined;
  };
}
