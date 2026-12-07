/** Rendezvous preserves the host's persist-before-execute backpressure. */
export class RuntimeChannel<T> {
  private pending: { value: T; accept: () => void }[] = [];
  private wake: (() => void) | undefined;
  private stopped = false;
  private failure?: unknown;

  async send(value: T): Promise<void> {
    if (this.stopped) throw new Error("Runtime stream closed");
    await new Promise<void>((accept) => {
      this.pending.push({ value, accept });
      this.wake?.();
    });
    if (this.stopped) throw new Error("Runtime stream closed");
  }

  close(failure?: unknown): void {
    this.failure = failure;
    this.stopped = true;
    for (const item of this.pending) item.accept();
    this.wake?.();
  }

  async *read(): AsyncGenerator<T> {
    while (true) {
      if (this.pending.length) {
        const item = this.pending.shift()!;
        try {
          yield item.value;
        } finally {
          item.accept();
        }
      } else if (this.stopped) {
        if (this.failure) throw this.failure;
        return;
      } else {
        await new Promise<void>((resolve) => {
          this.wake = resolve;
        });
        this.wake = undefined;
      }
    }
  }
}
