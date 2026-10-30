import { toNamespacedPath } from "node:path";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";

export interface MemoryModelRequest {
  prompt: string;
  system?: string;
  tier?: "light" | "heavy";
  max_tokens?: number;
  temperature?: number;
  response_format?: "text" | "json";
}

/** One private stdio channel. No shell, HTTP port, Python discovery or pip at runtime. */
export class OctopMemoryWorker {
  private process: ChildProcessWithoutNullStreams;
  private processClosed: Promise<void>;
  private sequence = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;
  private pending = new Map<
    number,
    {
      resolve(value: unknown): void;
      reject(error: Error): void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private controller = new AbortController();
  constructor(
    executable: string,
    script: string,
    database: string,
    namespace: string,
    workspace: string,
    private model: (
      request: MemoryModelRequest,
      signal: AbortSignal,
    ) => Promise<string>,
  ) {
    // Installed npm paths can exceed the legacy Windows process path limit.
    this.process = spawn(
      toNamespacedPath(executable),
      [
        "-I",
        "-B",
        "-u",
        "-X",
        "utf8",
        toNamespacedPath(script),
        "--database",
        database,
        "--namespace",
        namespace,
        "--workspace",
        workspace,
      ],
      { windowsHide: true, stdio: "pipe" },
    );
    this.processClosed = new Promise((resolve) => {
      this.process.once("close", () => resolve());
    });
    const lines = createInterface({ input: this.process.stdout });
    lines.on("line", (line) => {
      try {
        const message = JSON.parse(line);
        if (message.method === "model.complete") {
          void this.model(message.params, this.controller.signal).then(
            (result) => this.write({ id: message.id, result }),
            () =>
              this.write({
                id: message.id,
                error: { message: "Memory model is unavailable" },
              }),
          );
          return;
        }
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.error) pending.reject(new Error(message.error.message));
        else pending.resolve(message.result);
      } catch (error) {
        this.fail(
          new Error("Memory process returned an invalid response", {
            cause: error,
          }),
        );
      }
    });
    this.process.stderr.on("data", (value) =>
      console.warn("[octop-memory]", String(value).slice(0, 4000)),
    );
    this.process.once("error", (error) => this.fail(error));
    this.process.stdin.on("error", (error) => this.fail(error));
    this.process.once("exit", () =>
      this.fail(
        new Error("Memory process stopped; reopen the memory page to retry"),
      ),
    );
  }

  get stopped() {
    return this.closed;
  }

  request<T>(
    method: string,
    params: Record<string, unknown> = {},
    timeout = 30000,
    signal?: AbortSignal,
  ): Promise<T> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    return new Promise<T>((resolve, reject) => {
      let running = false;
      const cleanup = () => signal?.removeEventListener("abort", abort);
      const abort = () => {
        cleanup();
        if (running)
          this.close(
            signal!.reason instanceof Error
              ? signal!.reason
              : new Error("Memory operation cancelled", {
                  cause: signal!.reason,
                }),
          );
        reject(signal!.reason);
      };
      signal?.addEventListener("abort", abort, { once: true });
      const task = this.queue
        .catch(() => {})
        .then(() => {
          signal?.throwIfAborted();
          running = true;
          return this.send<T>(method, params, timeout);
        });
      this.queue = task;
      task.then(
        (value) => {
          cleanup();
          resolve(value);
        },
        (error) => {
          cleanup();
          reject(error);
        },
      );
    });
  }

  private send<T>(
    method: string,
    params: Record<string, unknown>,
    timeout: number,
  ): Promise<T> {
    if (this.closed)
      return Promise.reject(new Error("Memory process is unavailable"));
    const id = ++this.sequence;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.close(
          new Error("Memory operation timed out; retry from the memory page"),
        );
      }, timeout);
      timer.unref();
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });
      this.write({ id, method, params });
    });
  }

  close(error = new Error("Memory process closed")): void {
    this.fail(error);
    this.process.kill();
  }

  waitForClose(): Promise<void> {
    return this.processClosed;
  }

  private write(message: unknown): void {
    if (!this.closed && !this.process.stdin.destroyed)
      this.process.stdin.write(
        JSON.stringify({ jsonrpc: "2.0", ...(message as object) }) + "\n",
        (error) => {
          if (error) this.fail(error);
        },
      );
  }

  private fail(error: Error): void {
    if (this.closed) return;
    this.closed = true;
    this.controller.abort(error);
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    this.process.kill();
  }
}
