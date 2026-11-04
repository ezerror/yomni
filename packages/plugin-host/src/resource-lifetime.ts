import type {
  PluginFinalizationLease,
  PluginLifetime,
  ResourceDrainOptions,
  ResourcePhase,
} from "@anypal/contracts";

export interface ResourceLifetimeOptions {
  /** Bind finalization authority to this owner without changing the callback's result. */
  runFinalizer?: <T>(lease: PluginFinalizationLease, callback: () => T) => T;
  /** Join the affected graph's drain barrier, never its disposal promise. */
  awaitDisposal?: () => Promise<void>;
}

import { scheduleDeadline } from "./deadline";

/** A drain deadline revokes the generation; arbitrary synchronous code cannot be interrupted. */
export class ResourceDrainTimeoutError extends Error {
  readonly code = "RESOURCE_DRAIN_TIMEOUT";

  constructor(readonly timeoutMs: number) {
    super(`Resource finalization exceeded ${timeoutMs}ms`);
    this.name = "ResourceDrainTimeoutError";
  }
}

/** Await cooperative work while observing its late settlement after authority is revoked. */
function untilRevoked<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener("abort", abort);
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    work.then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", abort);
    });
    if (signal.aborted) abort();
  });
}

/** One ownership tree; work cancellation leaves finalization and subscriptions alive until disposal. */
export class ResourceLifetime implements PluginLifetime {
  readonly generation = Symbol("resource-generation");
  private readonly controller = new AbortController();
  readonly signal = this.controller.signal;
  private readonly revocation = new AbortController();
  readonly revokedSignal = this.revocation.signal;
  private currentPhase: ResourcePhase = "active";
  private readonly children = new Set<ResourceLifetime>();
  private readonly disposers = new Set<() => void | Promise<void>>();
  private readonly finalizers = new Set<
    (lease: PluginFinalizationLease) => void | Promise<void>
  >();
  private readonly executing = new Set<Promise<unknown>>();
  private draining: Promise<void> | undefined;
  private pending: Promise<void> | undefined;
  private detach: (() => void) | undefined;
  private parent: ResourceLifetime | undefined;

  constructor(
    signal?: AbortSignal,
    private readonly options: ResourceLifetimeOptions = {},
  ) {
    if (!signal) return;
    const abort = () => {
      // An external signal is explicit revocation, not a request to keep its authority for drain.
      this.revoke(signal.reason);
      void this.dispose(signal.reason).catch(() => {});
    };
    if (signal.aborted) abort();
    else {
      signal.addEventListener("abort", abort, { once: true });
      this.detach = () => signal.removeEventListener("abort", abort);
    }
  }

  get phase(): ResourcePhase {
    return this.currentPhase;
  }

  fork(signal?: AbortSignal): ResourceLifetime {
    this.signal.throwIfAborted();
    signal?.throwIfAborted();
    const child = new ResourceLifetime(signal, this.options);
    child.parent = this;
    this.children.add(child);
    return child;
  }

  defer(dispose: () => void | Promise<void>): () => void {
    this.signal.throwIfAborted();
    this.disposers.add(dispose);
    return () => {
      this.disposers.delete(dispose);
    };
  }

  /** Register while active; closing cannot acquire a new finalization capability. */
  finalize(
    callback: (lease: PluginFinalizationLease) => void | Promise<void>,
  ): () => void {
    this.signal.throwIfAborted();
    this.finalizers.add(callback);
    return () => {
      this.finalizers.delete(callback);
    };
  }

  /** Runtime-owned work stays retained after its public cancellation race ends. */
  retain(work: Promise<unknown>): void {
    if (this.revokedSignal.aborted) return;
    this.executing.add(work);
    const release = () => this.executing.delete(work);
    void work.then(release, release);
  }

  /** Stop all ordinary work before running any finalizer; retain subscriptions and providers. */
  quiesce(
    reason: unknown = new DOMException("RESOURCE_QUIESCING", "AbortError"),
  ): void {
    if (this.currentPhase === "active") this.currentPhase = "quiescing";
    this.controller.abort(reason);
    for (const child of this.children) child.quiesce(reason);
  }

  /** Immediately withdraw existing authority, including any closing lease. */
  revoke(
    reason: unknown = new DOMException("RESOURCE_REVOKED", "AbortError"),
  ): void {
    if (this.currentPhase === "active") this.currentPhase = "quiescing";
    this.controller.abort(reason);
    this.revocation.abort(reason);
    for (const child of this.children) child.revoke(reason);
  }

  /** Run the whole tree's finalizers concurrently; data writers and barriers coordinate in their owners. */
  drain(options: ResourceDrainOptions = {}): Promise<void> {
    if (this.draining) return this.draining;
    const timeoutMs = options.timeoutMs ?? 0;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0)
      throw new RangeError(
        "Resource drain timeout must be a finite timer duration",
      );
    const deadline = timeoutMs ? Date.now() + timeoutMs : Infinity;
    const children = [...this.children];
    const finalizers = [...this.finalizers];
    this.finalizers.clear();
    // Publish before cancellation listeners can re-enter drain or dispose.
    this.draining = Promise.resolve().then(async () => {
      if (this.currentPhase !== "disposed" && this.currentPhase !== "disposing")
        this.currentPhase = "draining";
      let cancelDeadline: (() => void) | undefined;
      try {
        if (!this.revokedSignal.aborted)
          cancelDeadline = scheduleDeadline(timeoutMs, () => {
            this.revoke(new ResourceDrainTimeoutError(timeoutMs));
          });
        const results = await Promise.allSettled([
          ...children.map((child) => child.drain({ timeoutMs })),
          ...(!this.revokedSignal.aborted
            ? finalizers.map((callback) =>
                this.runFinalizer(callback, deadline, timeoutMs),
              )
            : []),
        ]);
        const failures = results.flatMap((result) =>
          result.status === "rejected" ? [result.reason] : [],
        );
        try {
          // Finalizers may dispatch completion calls. Join their actual work,
          // including iterator cleanup, after all finalizers have returned.
          while (this.executing.size && !this.revokedSignal.aborted)
            await untilRevoked(
              Promise.allSettled([...this.executing]),
              this.revokedSignal,
            );
        } catch (error) {
          failures.push(error);
        }
        if (
          this.revokedSignal.reason instanceof ResourceDrainTimeoutError &&
          !failures.includes(this.revokedSignal.reason)
        )
          failures.push(this.revokedSignal.reason);
        if (failures.length)
          throw new AggregateError(failures, "Resource finalization failed");
      } finally {
        cancelDeadline?.();
      }
    });
    this.quiesce();
    return this.draining;
  }

  private async runFinalizer(
    callback: (lease: PluginFinalizationLease) => void | Promise<void>,
    deadline: number,
    timeoutMs: number,
  ): Promise<void> {
    const completed = new AbortController();
    const signal = AbortSignal.any([this.revokedSignal, completed.signal]);
    const lease: PluginFinalizationLease = {
      generation: this.generation,
      signal,
      deadline,
      assertActive: () => {
        signal.throwIfAborted();
        if (Date.now() >= deadline) {
          this.revoke(new ResourceDrainTimeoutError(timeoutMs));
          signal.throwIfAborted();
        }
        if (this.currentPhase !== "draining")
          throw new Error("RESOURCE_FINALIZATION_EXPIRED");
      },
    };
    try {
      const work = Promise.resolve().then(() => {
        lease.assertActive();
        return this.options.runFinalizer
          ? this.options.runFinalizer(lease, () => callback(lease))
          : callback(lease);
      });
      await untilRevoked(work, signal);
    } finally {
      completed.abort(new Error("RESOURCE_FINALIZATION_SETTLED"));
    }
  }

  /** A child cannot release a projection while an ancestor still drains its writers. */
  private async awaitAncestorDrains(): Promise<void> {
    let parent = this.parent;
    while (parent) {
      await parent.draining?.catch(() => {});
      parent = parent.parent;
    }
  }

  dispose(
    reason: unknown = new DOMException("RESOURCE_DISPOSED", "AbortError"),
  ): Promise<void> {
    if (this.pending) return this.pending;
    // Install before abort listeners can re-enter disposal.
    this.pending = Promise.resolve().then(async () => {
      const failures: unknown[] = [];
      try {
        await this.drain();
      } catch (error) {
        failures.push(error);
      }
      await this.awaitAncestorDrains();
      try {
        await this.options.awaitDisposal?.();
      } catch (error) {
        failures.push(error);
      }
      this.currentPhase = "disposing";
      this.revoke(reason);
      const children = [...this.children];
      const disposers = [...this.disposers].reverse();
      this.children.clear();
      this.disposers.clear();
      try {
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
      } finally {
        this.currentPhase = "disposed";
        this.detach?.();
        this.detach = undefined;
        this.parent?.children.delete(this);
        this.parent = undefined;
      }
      if (failures.length)
        throw new AggregateError(failures, "Resource cleanup failed");
    });
    this.quiesce(reason);
    // Establish the tree's barrier before a cancellation listener's disposal microtask runs.
    void this.drain().catch(() => {});
    return this.pending;
  }
}
