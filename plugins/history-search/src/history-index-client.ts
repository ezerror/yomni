import { Worker } from "node:worker_threads";
import { rm } from "node:fs/promises";
import type { HistorySearchDocument as Conversation } from "@anypal/contracts/history-search";
import type { HistoryIndexPage } from "./history-index-repository";

export class HistoryIndexClient {
  private readonly worker: Worker;
  private sequence = 0;
  private failed = false;
  private closing = false;
  private discard?: Promise<void>;
  private readonly pending = new Map<
    number,
    {
      resolve(value: unknown): void;
      reject(error: Error): void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  constructor(
    workerPath: string,
    private readonly databasePath: string,
  ) {
    this.worker = new Worker(workerPath, { workerData: { databasePath } });
    this.worker.on(
      "message",
      ({
        id,
        result,
        error,
      }: {
        id: number;
        result?: unknown;
        error?: string;
      }) => {
        const request = this.pending.get(id);
        if (!request) return;
        clearTimeout(request.timer);
        this.pending.delete(id);
        if (error) request.reject(new Error(error));
        else request.resolve(result);
      },
    );
    this.worker.on("error", (error) => this.invalidate(error));
    this.worker.on("exit", () => {
      if (!this.closing)
        this.invalidate(new Error("History index worker exited"));
    });
  }
  private invalidate(error: Error): void {
    if (this.failed) return;
    this.failed = true;
    for (const request of this.pending.values()) {
      clearTimeout(request.timer);
      request.reject(error);
    }
    this.pending.clear();
    this.discard = (async () => {
      await this.worker.terminate();
      for (const suffix of ["", "-journal", "-wal", "-shm"])
        await rm(this.databasePath + suffix, { force: true });
    })();
    // Keep the rejection available to deletion callers without unhandled promises.
    void this.discard.catch(() => {});
  }
  private call(method: string, args: unknown[]): Promise<unknown> {
    if (this.failed || this.closing)
      return Promise.reject(new Error("History index unavailable"));
    if (this.pending.size >= 64)
      return Promise.reject(new Error("History index queue full"));
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => this.invalidate(new Error("History index timed out")),
        5000,
      );
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.worker.postMessage({ id, method, args });
      } catch (error) {
        this.invalidate(
          error instanceof Error
            ? error
            : new Error("History index send failed"),
        );
      }
    });
  }
  async update(conversation: Conversation): Promise<void> {
    if (this.failed || this.closing) return;
    try {
      await this.call("update", [
        {
          id: conversation.id,
          projectId: conversation.projectId,
          updatedAt: conversation.updatedAt,
          deletedAt: conversation.deletedAt,
          messages: conversation.messages.map(({ id, role, content }) => ({
            id,
            role,
            content,
          })),
        },
      ]);
    } catch (error) {
      this.invalidate(error as Error);
    }
  }
  async remove(id: string): Promise<void> {
    try {
      if (!this.failed) await this.call("remove", [id]);
    } catch (error) {
      this.invalidate(error as Error);
    }
    if (this.failed) await this.discard;
  }
  async prune(ids: readonly string[]): Promise<void> {
    try {
      if (!this.failed) await this.call("prune", [ids]);
    } catch (error) {
      this.invalidate(error as Error);
    }
    if (this.failed) await this.discard;
  }
  async search(
    project: string | undefined,
    query: string,
    offset: number,
  ): Promise<HistoryIndexPage | null> {
    if (this.failed || this.closing) return null;
    try {
      return (await this.call("search", [
        project,
        query,
        offset,
      ])) as HistoryIndexPage;
    } catch (error) {
      this.invalidate(error as Error);
      return null;
    }
  }
  async close(): Promise<void> {
    if (this.closing) return;
    if (this.failed) {
      await this.discard;
      return;
    }
    const result = this.call("close", []);
    this.closing = true;
    try {
      await result;
    } finally {
      await this.worker.terminate();
    }
  }
}
