import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { LOCAL_EMBEDDING_RUNTIME_VERSION } from "./catalog";

const workerScript = String.raw`
import json, sys
from fastembed import TextEmbedding
model = TextEmbedding(model_name=sys.argv[1], cache_dir=sys.argv[2])
print(json.dumps({"ready": True}), flush=True)
for line in sys.stdin:
    request = json.loads(line)
    try:
        vectors = [[float(x) for x in row] for row in model.embed(request["texts"])]
        print(json.dumps({"id": request["id"], "vectors": vectors}, separators=(",", ":")), flush=True)
    except Exception:
        print(json.dumps({"id": request["id"], "error": True}), flush=True)
`;
export interface EmbeddingWorker {
  start(): Promise<void>;
  embed(texts: readonly string[], signal: AbortSignal): Promise<number[][]>;
  stop(): Promise<void>;
}
interface Pending {
  resolve(value: number[][]): void;
  reject(error: Error): void;
}
const stopped = () =>
  new Error("Local embedding worker stopped; retry the request");

/** One model owns one process tree; cancelling a single inference only releases its own waiter. */
export class LocalEmbeddingWorker implements EmbeddingWorker {
  private readonly pending = new Map<string, Pending>();
  private readonly ready: Promise<void>;
  private readonly exited: Promise<void>;
  private stopPromise: Promise<void> | undefined;
  private failed = false;
  private rejectReady: (error: Error) => void = () => {};
  private readonly child: ChildProcessWithoutNullStreams;
  constructor(
    model: string,
    cache: string,
    spawnWorker = () =>
      spawn(
        "uv",
        [
          "run",
          "--isolated",
          "--no-project",
          "--python",
          "3.12",
          "--with",
          `fastembed==${LOCAL_EMBEDDING_RUNTIME_VERSION}`,
          "--with",
          "socksio",
          "python",
          "-u",
          "-c",
          workerScript,
          model,
          cache,
        ],
        {
          windowsHide: true,
          detached: process.platform !== "win32",
          stdio: "pipe",
          env: {
            ...process.env,
            PYTHONIOENCODING: "utf-8",
            HF_HUB_DISABLE_SYMLINKS_WARNING: "1",
          },
        },
      ),
  ) {
    this.child = spawnWorker();
    this.child.stderr.resume();
    this.exited = new Promise<void>((resolve) => {
      this.child.once("close", () => resolve());
      this.child.once("error", () => resolve());
    });
    const lines = createInterface({ input: this.child.stdout });
    this.ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.fail();
        void this.stop();
      }, 15 * 60000);
      timer.unref();
      this.rejectReady = (error) => {
        clearTimeout(timer);
        reject(error);
      };
      this.child.once("error", () => this.fail());
      this.child.once("exit", () => {
        this.fail();
        lines.close();
      });
      lines.on("line", (line) => {
        let reply: {
          id?: string;
          ready?: boolean;
          error?: boolean;
          vectors?: number[][];
        };
        try {
          reply = JSON.parse(line);
        } catch {
          return;
        }
        if (reply.ready && !this.failed) {
          clearTimeout(timer);
          resolve();
          return;
        }
        if (!reply.id) return;
        const pending = this.pending.get(reply.id);
        if (!pending) return;
        this.pending.delete(reply.id);
        if (reply.error || !Array.isArray(reply.vectors))
          pending.reject(new Error("Local embedding inference failed; retry"));
        else pending.resolve(reply.vectors);
      });
    });
    // Spawn can fail before a consumer starts waiting for readiness.
    void this.ready.catch(() => {});
  }
  private fail() {
    this.failed = true;
    this.rejectReady(
      new Error(
        "Local embedding worker could not start; check uv, network access and model files, then retry",
      ),
    );
    for (const item of this.pending.values()) item.reject(stopped());
    this.pending.clear();
  }
  start(): Promise<void> {
    return this.ready;
  }
  async embed(
    texts: readonly string[],
    signal: AbortSignal,
  ): Promise<number[][]> {
    signal.throwIfAborted();
    await Promise.race([
      this.ready,
      new Promise<never>((_, reject) => {
        const abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
        void this.ready
          .finally(() => signal.removeEventListener("abort", abort))
          .catch(() => {});
      }),
    ]);
    signal.throwIfAborted();
    if (this.failed) throw stopped();
    const id = randomUUID();
    return new Promise<number[][]>((resolve, reject) => {
      const abort = () => {
        this.pending.delete(id);
        reject(signal.reason);
      };
      const clean = () => signal.removeEventListener("abort", abort);
      signal.addEventListener("abort", abort, { once: true });
      this.pending.set(id, {
        resolve: (vectors) => {
          clean();
          if (
            vectors.length !== texts.length ||
            !vectors[0]?.length ||
            vectors.some(
              (row) =>
                !Array.isArray(row) ||
                row.length !== vectors[0]!.length ||
                row.some(
                  (value) =>
                    typeof value !== "number" || !Number.isFinite(value),
                ),
            )
          )
            reject(
              new Error("Local embedding worker returned invalid vectors"),
            );
          else resolve(vectors);
        },
        reject: (error) => {
          clean();
          reject(error);
        },
      });
      if (signal.aborted) {
        abort();
        return;
      }
      this.child.stdin.write(`${JSON.stringify({ id, texts })}\n`, (error) => {
        if (error) {
          this.pending
            .get(id)
            ?.reject(new Error("Local embedding request could not be sent"));
          this.pending.delete(id);
        }
      });
    });
  }
  stop(): Promise<void> {
    return (this.stopPromise ??= (async () => {
      this.fail();
      const child = this.child;
      if (child.exitCode !== null || child.signalCode !== null) {
        await this.exited;
        return;
      }
      if (process.platform === "win32" && child.pid) {
        await new Promise<void>((resolve) => {
          const killer = spawn(
            join(
              process.env.SystemRoot ?? "C:\\Windows",
              "System32",
              "taskkill.exe",
            ),
            ["/PID", String(child.pid), "/T", "/F"],
            { windowsHide: true, stdio: "ignore" },
          );
          killer.once("error", () => {
            child.kill();
            resolve();
          });
          killer.once("close", () => resolve());
        });
      } else {
        try {
          if (child.pid) process.kill(-child.pid, "SIGTERM");
          else child.kill();
        } catch {
          child.kill();
        }
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        this.exited,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, 5000);
          timer.unref();
        }),
      ]);
      clearTimeout(timer);
      if (child.exitCode === null && child.signalCode === null) {
        try {
          if (process.platform !== "win32" && child.pid)
            process.kill(-child.pid, "SIGKILL");
          else child.kill("SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
        await Promise.race([
          this.exited,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () =>
                reject(
                  new Error(
                    "Local embedding worker did not exit after termination",
                  ),
                ),
              5000,
            );
            timer.unref();
          }),
        ]).finally(() => clearTimeout(timer));
      }
    })());
  }
}
