import type { SessionDeletedEvent, SessionId } from "@anypal/contracts";
import type { ConversationService } from "./conversation-service";

export interface SessionCleanupDelivery {
  owners(): string[];
  setPending?(owners: readonly string[]): void;
  deliver(
    owner: string,
    event: SessionDeletedEvent,
    signal: AbortSignal,
  ): Promise<boolean>;
}

/** Durable deletion and plugin cleanup replay, independent of run execution. */
export class SessionCleanupService {
  private readonly shutdown = new AbortController();
  private running: Promise<void> | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private revision = 0;
  private readonly pendingOwners = new Set<string>();

  constructor(
    private readonly conversations: ConversationService,
    private readonly delivery: SessionCleanupDelivery | undefined,
    private readonly cancelSession: (sessionId: SessionId) => void,
  ) {}

  startReplay(): Promise<void> {
    if (this.shutdown.signal.aborted) return Promise.resolve();
    if (!this.timer) {
      this.timer = setInterval(() => {
        void this.process().catch((error) =>
          console.warn("[Session cleanup replay]", error),
        );
      }, 60_000);
      this.timer.unref();
    }
    return this.process();
  }

  async deleteSession(
    sessionId: SessionId,
    forgetDerivedData = false,
  ): Promise<void> {
    const owners = this.delivery?.owners() ?? [];
    let cleanupFailure: { error: unknown } | undefined;
    try {
      await this.conversations.delete(sessionId, { owners, forgetDerivedData });
    } catch (error) {
      // The tombstone can be durable even if a subsequent unlink failed.
      if (await this.conversations.get(sessionId)) throw error;
      cleanupFailure = { error };
    }
    this.revision++;
    owners.forEach((owner) => this.pendingOwners.add(owner));
    this.delivery?.setPending?.([...this.pendingOwners]);
    this.cancelSession(sessionId);
    void this.process().catch((error) =>
      console.warn("[Session cleanup]", error),
    );
    if (cleanupFailure) throw cleanupFailure.error;
  }

  process(): Promise<void> {
    if (this.running) return this.running;
    const startedRevision = this.revision;
    this.running = (async () => {
      if (!this.delivery || this.shutdown.signal.aborted) return;
      const events = await this.conversations.pendingPluginCleanups();
      events.forEach((event) =>
        event.owners.forEach((owner) => this.pendingOwners.add(owner)),
      );
      this.delivery.setPending?.([...this.pendingOwners]);
      for (const event of events) {
        for (const owner of event.owners) {
          if (this.shutdown.signal.aborted) return;
          try {
            if (await this.delivery.deliver(owner, event, this.shutdown.signal))
              await this.conversations.acknowledgePluginCleanup(
                event.sessionId as SessionId,
                owner,
              );
          } catch (error) {
            console.warn("[Session cleanup delivery]", owner, error);
          }
        }
      }
      const revision = this.revision;
      const remaining = await this.conversations.pendingPluginCleanups();
      if (revision === this.revision) {
        this.pendingOwners.clear();
        remaining.forEach((event) =>
          event.owners.forEach((owner) => this.pendingOwners.add(owner)),
        );
        this.delivery.setPending?.([...this.pendingOwners]);
      }
    })().finally(() => {
      this.running = undefined;
      // Drain deletions that arrived after this pass captured its queue snapshot.
      if (this.revision !== startedRevision && !this.shutdown.signal.aborted)
        void this.process().catch((error) =>
          console.warn("[Session cleanup follow-up]", error),
        );
    });
    return this.running;
  }

  async close(): Promise<void> {
    this.shutdown.abort();
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.running;
  }
}
