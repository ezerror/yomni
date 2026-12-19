import { isDeepStrictEqual } from "node:util";
import type { NotificationSnapshot } from "@yomni/contracts";
import { readJson, writeJson } from "./atomic-json";
import { isInboxItemActive } from "../shared/inbox-state";

export const emptyNotifications = (): NotificationSnapshot => ({
  revision: 0,
  items: [],
  preferences: {
    desktop: true,
    sound: false,
    doNotDisturb: false,
    mutedSources: [],
  },
});

/** A separate system store; old plugin inboxes are deliberately not imported. */
export class NotificationStore {
  private state = emptyNotifications();
  private queue = Promise.resolve();
  private closed = false;
  constructor(private readonly file: string) {}
  async initialize() {
    this.state = await readJson(this.file, emptyNotifications());
  }
  snapshot(): NotificationSnapshot {
    return structuredClone(this.state);
  }
  async close() {
    this.closed = true;
    await this.queue;
  }
  transact(operation: (next: NotificationSnapshot) => void) {
    if (this.closed)
      return Promise.reject(
        new Error("Enable Notifications before changing its history"),
      );
    const task = this.queue.then(async () => {
      const next = this.snapshot();
      operation(next);
      const byId = new Map(this.state.items.map((item) => [item.id, item]));
      for (const item of next.items) {
        const previous = byId.get(item.id);
        if (previous?.pending && !item.pending)
          item.resolvedAt = new Date().toISOString();
        if (item.pending) delete item.resolvedAt;
        if (!isInboxItemActive(item)) delete item.snoozedUntil;
      }
      // Never evict actionable notices to make room for transient history.
      const pending = next.items.filter((item) => item.pending);
      next.items = [
        ...pending,
        ...next.items.filter((item) => !item.pending).slice(-500),
      ];
      // Compare inside the write queue, after resolving and pruning records.
      // A source can replay its current request set on every reconnect.
      if (isDeepStrictEqual(next, this.state)) return;
      next.revision++;
      await writeJson(this.file, next);
      this.state = next;
      return this.snapshot();
    });
    this.queue = task.then(
      () => {},
      () => {},
    );
    return task;
  }
}
