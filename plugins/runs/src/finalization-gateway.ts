import { AsyncResource } from "node:async_hooks";
import type {
  PluginFinalizationLease,
  ServiceCallScope,
} from "@anypal/contracts/plugin";

type CompletionRunner = <T>(callback: () => Promise<T>) => Promise<T>;
/** Private bridge for background terminal work, authorized only during this activation's registered finalizer. */
export class FinalizationGateway {
  private runner: CompletionRunner | undefined;
  private lease: PluginFinalizationLease | undefined;
  private readonly waiting = new Set<{
    run: () => void;
    reject: (cause: unknown) => void;
  }>();
  constructor(
    private readonly ordinary: AbortSignal,
    private readonly revoked: AbortSignal,
  ) {
    revoked.addEventListener("abort", () => this.close(revoked.reason), {
      once: true,
    });
  }
  async invoke<T>(
    scope: ServiceCallScope | undefined,
    callback: (scope: ServiceCallScope) => Promise<T>,
  ): Promise<T> {
    this.revoked.throwIfAborted();
    if (!this.ordinary.aborted) return callback(scope ?? {});
    if (!this.runner)
      await new Promise<void>((resolve, reject) =>
        this.waiting.add({ run: resolve, reject }),
      );
    this.revoked.throwIfAborted();
    const lease = this.lease;
    const runner = this.runner;
    if (!lease || !runner) throw new Error("Run completion authority expired");
    lease.assertActive();
    return runner(async () => {
      lease.assertActive();
      return callback({ ...scope, signal: lease.signal });
    });
  }

  /**
   * Idempotent journal operations may cross ordinary-call revocation while
   * already in flight. Retry the SAME minted events under completion authority;
   * retrying drafts would instead allocate new sequence/hash identities.
   */
  async retryOnQuiesce<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (
        !this.ordinary.aborted ||
        this.revoked.aborted ||
        !error ||
        typeof error !== "object" ||
        !("code" in error) ||
        typeof error.code !== "string" ||
        !["CANCELLED", "UNAVAILABLE", "DISABLED"].includes(error.code)
      )
        throw error;
      return this.invoke(undefined, async () => operation());
    }
  }
  enter(lease: PluginFinalizationLease): void {
    lease.assertActive();
    this.lease = lease;
    const runner: CompletionRunner = <T>(callback: () => Promise<T>) => {
      lease.assertActive();
      return callback();
    };
    this.runner = AsyncResource.bind(runner) as CompletionRunner;
    for (const pending of this.waiting) pending.run();
    this.waiting.clear();
  }
  close(cause: unknown = new Error("Run completion authority expired")): void {
    this.runner = undefined;
    this.lease = undefined;
    for (const pending of this.waiting) pending.reject(cause);
    this.waiting.clear();
  }
}
