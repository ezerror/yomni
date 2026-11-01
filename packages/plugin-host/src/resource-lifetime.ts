import type { PluginLifetime } from "@anypal/contracts";

/** One ownership tree for plugin activations, operations and contributed UI. */
export class ResourceLifetime implements PluginLifetime {
  private readonly controller = new AbortController();
  readonly signal = this.controller.signal;
  private readonly children = new Set<ResourceLifetime>();
  private readonly disposers = new Set<() => void | Promise<void>>();
  private pending: Promise<void> | undefined;
  private detach: (() => void) | undefined;

  constructor(signal?: AbortSignal) {
    if (!signal) return;
    const abort = () => {
      void this.dispose(signal.reason).catch(() => {});
    };
    if (signal.aborted) this.controller.abort(signal.reason);
    else {
      signal.addEventListener("abort", abort, { once: true });
      this.detach = () => signal.removeEventListener("abort", abort);
    }
  }

  fork(signal?: AbortSignal): ResourceLifetime {
    this.signal.throwIfAborted();
    signal?.throwIfAborted();
    const child = new ResourceLifetime(signal);
    this.children.add(child);
    child.defer(() => {
      this.children.delete(child);
    });
    return child;
  }

  defer(dispose: () => void | Promise<void>): () => void {
    this.signal.throwIfAborted();
    this.disposers.add(dispose);
    return () => {
      this.disposers.delete(dispose);
    };
  }

  dispose(reason: unknown = new Error("RESOURCE_DISPOSED")): Promise<void> {
    if (this.pending) return this.pending;
    const children = [...this.children];
    const disposers = [...this.disposers].reverse();
    this.children.clear();
    this.disposers.clear();
    // Install the shared promise before abort listeners can re-enter disposal.
    this.pending = Promise.resolve().then(async () => {
      const failures: unknown[] = [];
      for (const child of children) {
        try {
          await child.dispose(reason);
        } catch (error) {
          failures.push(error);
        }
      }
      for (const dispose of disposers) {
        try {
          await dispose();
        } catch (error) {
          failures.push(error);
        }
      }
      if (failures.length)
        throw new AggregateError(failures, "Resource cleanup failed");
    });
    this.detach?.();
    this.detach = undefined;
    this.controller.abort(reason);
    for (const child of children) void child.dispose(reason).catch(() => {});
    return this.pending;
  }
}
