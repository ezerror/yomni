import { AsyncResource } from "node:async_hooks";
import type { PluginContext } from "@anypal/contracts/plugin";
import type { ConversationWorkflowDeleted } from "@anypal/contracts/conversation-workflow";
import { conversationCleanupClient } from "@anypal/plugin-sdk/conversation-workflow";

/** Durable receipts belong to the workflow owner; delivery does not depend on a Run owner. */
export class WorkflowCleanupReplayer {
  private readonly invokeOwned: (
    operation: () => Promise<void>,
  ) => Promise<void>;
  private readonly controller = new AbortController();
  private subscription: AbortController | undefined;
  private readonly watchers = new Set<Promise<void>>();
  private running: Promise<void> | undefined;
  private dirty = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private start: ReturnType<typeof setImmediate> | undefined;

  constructor(
    private readonly host: PluginContext,
    private readonly setPending: (owners: readonly string[]) => Promise<void>,
    private readonly deliver: (
      owner: string,
      receipt: ConversationWorkflowDeleted,
      signal: AbortSignal,
    ) => Promise<boolean>,
  ) {
    this.invokeOwned = AsyncResource.bind((operation: () => Promise<void>) =>
      operation(),
    );
    host.lifetime.defer(async () => {
      this.controller.abort();
      this.subscription?.abort();
      if (this.timer) clearTimeout(this.timer);
      if (this.start) clearImmediate(this.start);
      await Promise.allSettled([this.running, ...this.watchers]);
    });
  }

  changed(): void {
    if (this.controller.signal.aborted || this.host.signal.aborted) return;
    this.subscription?.abort();
    const handle = this.host.services?.workflowCleanups;
    if (handle) {
      const controller = new AbortController();
      this.subscription = controller;
      const signal = AbortSignal.any([
        controller.signal,
        this.controller.signal,
        this.host.signal,
      ]);
      const watching = this.invokeOwned(async () => {
        try {
          const client = conversationCleanupClient(handle, { signal });
          // Subscribe before the snapshot so a concurrent deletion cannot be missed.
          for await (const _change of client.changes()) this.schedule();
        } catch (error) {
          if (!signal.aborted)
            console.warn(
              "Conversation cleanup subscription is unavailable",
              error,
            );
        }
      });
      this.watchers.add(watching);
      void watching
        .finally(() => this.watchers.delete(watching))
        .catch(() => {});
    }
    this.schedule();
  }

  private schedule(): void {
    if (this.controller.signal.aborted || this.host.signal.aborted) return;
    this.dirty = true;
    if (this.running || this.start) return;
    // Activation must publish its own provider permissions before dependent sources are demanded.
    this.start = setImmediate(() => {
      this.start = undefined;
      this.running = this.invokeOwned(async () => {
        do {
          this.dirty = false;
          try {
            await this.replay();
          } catch (error) {
            if (!this.host.signal.aborted && !this.controller.signal.aborted)
              console.warn("Conversation cleanup will retry", error);
          }
        } while (
          this.dirty &&
          !this.controller.signal.aborted &&
          !this.host.signal.aborted
        );
      }).finally(() => {
        this.running = undefined;
      });
    });
  }

  private async replay(): Promise<void> {
    const signal = AbortSignal.any([this.controller.signal, this.host.signal]);
    signal.throwIfAborted();
    const handle = this.host.services?.workflowCleanups;
    if (!handle) return; // Preserve the last known pending owners until the receipt source returns.
    const client = conversationCleanupClient(handle, { signal });
    const receipts = await client.pending();
    await this.setPending([
      ...new Set(receipts.flatMap((receipt) => [...receipt.owners])),
    ]);
    for (const receipt of receipts) {
      for (const owner of receipt.owners) {
        signal.throwIfAborted();
        if (await this.deliver(owner, receipt, signal))
          await client.acknowledge(receipt.sessionId, owner);
      }
    }
    const remaining = await client.pending();
    await this.setPending([
      ...new Set(remaining.flatMap((receipt) => [...receipt.owners])),
    ]);
    if (this.timer) clearTimeout(this.timer);
    if (remaining.length) {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        this.schedule();
      }, 30_000);
      this.timer.unref();
    }
  }
}
