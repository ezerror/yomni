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

  private schedule() {
    if (this.scheduled || this.settled) return;
    this.scheduled = true;
    // Layout cleanups and newly mounted nested contributions belong to one commit.
    queueMicrotask(() => {
      this.scheduled = false;
      if (!this.committed || this.settled) return;
      const tasks = [...this.tasks.values()];
      const failure = tasks.find((task) => task.error != null);
      if (failure) {
        this.settled = true;
        this.failed(failure.error);
      } else if (!tasks.some((task) => task.pending)) {
        this.settled = true;
        this.ready();
      }
    });
  }
}
