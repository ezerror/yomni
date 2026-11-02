import type {
  TaskContext,
  TaskSnapshot,
  TaskProgress,
} from "@anypal/contracts";
type Entry = {
  snapshot: TaskSnapshot;
  controller: AbortController;
  result?: unknown;
  done: Promise<void>;
  authority: AbortSignal;
  revoked?: boolean;
  detach: () => void;
};
const active = (status: TaskSnapshot["status"]) =>
  ["queued", "running", "cancelling"].includes(status);
export class TaskService {
  private readonly listeners = new Set<(snapshot?: TaskSnapshot) => void>();
  subscribe(listener: (snapshot?: TaskSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private notify(snapshot?: TaskSnapshot): void {
    this.changed(snapshot);
    for (const listener of this.listeners) {
      try {
        listener(snapshot ? structuredClone(snapshot) : undefined);
      } catch (error) {
        console.warn("Task listener failed", error);
      }
    }
  }
  private sequence = 0;
  private readonly progressOwners = new Map<string, TaskSnapshot>();
  private progressTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly entries = new Map<string, Entry>();
  constructor(
    private readonly changed: (snapshot?: TaskSnapshot) => void = () => {},
  ) {}
  list(): TaskSnapshot[] {
    return [...this.entries.values()].map((e) => structuredClone(e.snapshot));
  }
  revoked(id: string): boolean {
    const entry = this.entry(id);
    return !!entry.revoked || entry.authority.aborted;
  }
  snapshot(id: string): TaskSnapshot {
    return structuredClone(this.entry(id).snapshot);
  }
  private entry(id: string): Entry {
    const e = this.entries.get(id);
    if (!e) throw new Error("RESULT_EXPIRED");
    return e;
  }
  start(options: {
    owner: string;
    title: string;
    presentation?: TaskSnapshot["presentation"];
    binding: TaskSnapshot["binding"];
    scope: TaskSnapshot["scope"];
    signal: AbortSignal;
    settled?: () => void;
    run: (context: TaskContext) => Promise<unknown>;
  }): string {
    options.signal.throwIfAborted();
    const controller = new AbortController();
    const id = `${options.owner}:${++this.sequence}`;
    const snapshot: TaskSnapshot = {
      id,
      owner: options.owner,
      title: options.title,
      ...(options.presentation
        ? { presentation: structuredClone(options.presentation) }
        : {}),
      binding: structuredClone(options.binding),
      scope: options.scope,
      status: "queued",
      revision: 0,
      resultAvailable: false,
    };
    const abort = () => {
      controller.abort(options.signal.reason);
      if (active(snapshot.status)) {
        snapshot.status = "cancelling";
        this.emit(snapshot);
      }
    };
    options.signal.addEventListener("abort", abort, { once: true });
    const entry: Entry = {
      snapshot,
      controller,
      done: Promise.resolve(),
      authority: options.signal,
      detach: () => options.signal.removeEventListener("abort", abort),
    };
    this.entries.set(id, entry);
    entry.done = Promise.resolve().then(async () => {
      try {
        controller.signal.throwIfAborted();
        snapshot.status = "running";
        snapshot.startedAt = Date.now();
        this.emit(snapshot);
        const result = await options.run({
          signal: controller.signal,
          update: (p) => this.update(id, p),
        });
        controller.signal.throwIfAborted();
        const encoded = JSON.stringify(result ?? null);
        if (encoded === undefined)
          throw new Error("Task result must be JSON-serializable");
        entry.result = JSON.parse(encoded);
        snapshot.resultAvailable = true;
        snapshot.status = "succeeded";
      } catch (error) {
        snapshot.status = controller.signal.aborted ? "cancelled" : "failed";
        if (!controller.signal.aborted) {
          snapshot.error = {
            code: "TASK_FAILED",
            message: "执行失败；详情见宿主日志",
          };
          console.error("[TaskService]", id, error);
        }
      } finally {
        snapshot.endedAt = Date.now();
        entry.detach();
        options.settled?.();
        this.emit(snapshot);
      }
    });
    this.emit(snapshot);
    return id;
  }
  private emit(snapshot: TaskSnapshot) {
    snapshot.revision++;
    this.notify(snapshot);
  }
  private update(id: string, progress: TaskProgress) {
    const e = this.entry(id);
    if (e.controller.signal.aborted || !active(e.snapshot.status)) return;
    if (
      !Number.isFinite(progress.completed) ||
      progress.completed < 0 ||
      (progress.total !== undefined &&
        (!Number.isFinite(progress.total) ||
          progress.total < progress.completed))
    )
      throw new Error("Invalid task progress");
    e.snapshot.progress = structuredClone(progress);
    e.snapshot.revision++;
    this.progressOwners.set(e.snapshot.owner, e.snapshot);
    this.progressTimer ??= setTimeout(() => {
      this.progressTimer = undefined;
      for (const snapshot of this.progressOwners.values())
        this.notify(snapshot);
      this.progressOwners.clear();
    }, 100);
  }
  cancel(id: string): TaskSnapshot {
    const e = this.entry(id);
    if (active(e.snapshot.status)) {
      e.controller.abort(new Error("TASK_CANCELLED"));
      e.snapshot.status = "cancelling";
      this.emit(e.snapshot);
    }
    return this.snapshot(id);
  }
  async result(id: string): Promise<unknown> {
    const e = this.entry(id);
    await e.done;
    if (e.revoked || this.entries.get(id) !== e)
      throw new Error("RESULT_EXPIRED");
    if (e.snapshot.status !== "succeeded")
      throw Object.assign(
        new Error(
          e.snapshot.status === "cancelled" ? "TASK_CANCELLED" : "TASK_FAILED",
        ),
        {
          code:
            e.snapshot.status === "cancelled"
              ? "TASK_CANCELLED"
              : "TASK_FAILED",
        },
      );
    if (e.authority.aborted) throw new Error("RESULT_EXPIRED");
    return structuredClone(e.result);
  }
  invalidate(id: string) {
    const entry = this.entries.get(id);
    if (!entry) return;
    entry.revoked = true;
    if (active(entry.snapshot.status)) this.cancel(id);
    else this.dismiss(id);
  }
  dismiss(id: string) {
    const e = this.entries.get(id);
    if (e && !active(e.snapshot.status)) {
      this.entries.delete(id);
      this.notify(e.snapshot);
    }
  }
  async drain(timeoutMs?: number): Promise<void> {
    if (!timeoutMs) {
      await Promise.all(
        [...this.entries.values()]
          .filter((e) => active(e.snapshot.status))
          .map((e) => e.done),
      );
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.all(
          [...this.entries.values()]
            .filter((e) => active(e.snapshot.status))
            .map((e) => e.done),
        ),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  reset() {
    this.cancelWhere(() => true);
    this.entries.clear();
    this.notify();
  }
  cancelWhere(predicate: (snapshot: TaskSnapshot) => boolean) {
    for (const e of this.entries.values())
      if (active(e.snapshot.status) && predicate(e.snapshot))
        this.cancel(e.snapshot.id);
  }
}
