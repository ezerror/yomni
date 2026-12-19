/** Collects preparation work from a page's committed React tree. */
export class PagePreparation {
  private tasks = new Map<object, { pending: boolean; error: unknown }>();
  private committed = false;
  private settled = false;
  private scheduled = false;

  constructor(
    private readonly ready: () => void,
    private readonly failed: (error: unknown) => void,
  ) {}

  update(token: object, pending: boolean, error?: unknown) {
    this.tasks.set(token, { pending, error });
    this.schedule();
  }

  remove(token: object) {
    this.tasks.delete(token);
    this.schedule();
  }

  commit() {
    this.committed = true;
    this.schedule();
  }

  detach() {
    this.committed = false;
  }

  // Measuring a virtual list may mount more controls after the initial
  // commit. Inspect the current tasks without settling a second time.
  status() {
    let pending = !this.committed;
    for (const task of this.tasks.values()) {
      if (task.error != null) return { pending: false, error: task.error };
      if (task.pending) pending = true;
    }
    return { pending, error: undefined };
  }

  private schedule() {
    if (this.scheduled || this.settled) return;
    this.scheduled = true;
    // Layout cleanups and newly mounted nested contributions belong to one commit.
    queueMicrotask(() => {
      this.scheduled = false;
      if (!this.committed || this.settled) return;
      const { pending, error } = this.status();
      if (error != null) {
        this.settled = true;
        this.failed(error);
      } else if (!pending) {
        this.settled = true;
        this.ready();
      }
    });
  }
}
