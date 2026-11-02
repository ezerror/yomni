import type {
  NativeStorageUsage,
  StorageSnapshot,
  StorageUsage,
  StorageCategory,
} from "@anypal/contracts/storage-usage";
/** UI aggregation belongs here. The native scanner only labels native/plugin ownership. */
export class StorageUsageService {
  private state: StorageSnapshot = { status: "scanning", usage: null };
  private pending: Promise<void> | undefined;
  private started = false;
  private listeners = new Set<(value: StorageSnapshot) => void>();
  constructor(
    private readonly measure: () => Promise<NativeStorageUsage>,
    private readonly signal: AbortSignal,
  ) {}
  read() {
    if (!this.started) this.refresh();
    return structuredClone(this.state);
  }
  refresh() {
    this.signal.throwIfAborted();
    if (this.pending) return structuredClone(this.state);
    this.started = true;
    this.state = { status: "scanning", usage: this.state.usage };
    this.notify();
    this.pending = this.measure()
      .then((raw) => {
        this.signal.throwIfAborted();
        const categories = new Map<StorageCategory, number>();
        for (const item of raw.buckets) {
          const category: StorageCategory =
            item.kind === "plugin"
              ? "plugins"
              : item.id === "electron"
                ? "electron"
                : item.id === "cache"
                  ? "cache"
                  : item.id === "logs"
                    ? "logs"
                    : "other";
          categories.set(
            category,
            (categories.get(category) ?? 0) + item.bytes,
          );
        }
        const usage: StorageUsage = {
          totalBytes: raw.totalBytes,
          measuredAt: raw.measuredAt,
          categories: [...categories].map(([category, bytes]) => ({
            category,
            bytes,
          })),
        };
        this.state = { status: "ready", usage };
      })
      .catch((error) => {
        if (!this.signal.aborted) {
          console.warn("Storage measurement failed", error);
          this.state = { status: "error", usage: this.state.usage };
        }
      })
      .finally(() => {
        this.pending = undefined;
        if (!this.signal.aborted) this.notify();
      });
    return structuredClone(this.state);
  }
  subscribe(listener: (value: StorageSnapshot) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private notify() {
    for (const listener of this.listeners)
      listener(structuredClone(this.state));
  }
  async flush() {
    await this.pending;
  }
  close() {
    this.listeners.clear();
  }
}
