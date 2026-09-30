import type { NotificationSnapshot } from "@modera/contracts";
import { readJson, writeJson } from "../infrastructure/atomic-json";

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
  constructor(private readonly file: string) {}
  async initialize() {
    this.state = await readJson(this.file, emptyNotifications());
  }
  snapshot(): NotificationSnapshot {
    return structuredClone(this.state);
  }
  transact(operation: (next: NotificationSnapshot) => void) {
    const task = this.queue.then(async () => {
      const next = this.snapshot();
      operation(next);
      next.revision++;
      // Never evict actionable notices to make room for transient history.
      const pending = next.items.filter((item) => item.pending);
      next.items = [
        ...pending,
        ...next.items.filter((item) => !item.pending).slice(-500),
      ];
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
