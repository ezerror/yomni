import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { readJson, writeJson } from "../infrastructure/atomic-json";
import { terminateTree } from "../connections/transport/terminate-tree";
import type { TaskContext } from "@anypal/contracts";
import {
  LOCAL_EMBEDDING_MODELS,
  LOCAL_EMBEDDING_RUNTIME_VERSION,
} from "./local-embedding-catalog";
export { LOCAL_EMBEDDING_MODELS } from "./local-embedding-catalog";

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

type Reply = {
  id?: string;
  ready?: boolean;
  vectors?: number[][];
  error?: boolean;
};
type Pending = { resolve(value: number[][]): void; reject(error: Error): void };

class LocalEmbeddingWorker {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<string, Pending>();
  private readonly ready: Promise<void>;
  private failed = false;
  private stopped = false;

  constructor(model: string, cache: string) {
    this.child = spawn(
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
    );
    this.child.stderr.resume();
    this.ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        terminateTree(this.child);
        fail();
      }, 15 * 60_000);
      timer.unref();
      const fail = () => {
        clearTimeout(timer);
        this.failed = true;
        reject(
          new Error("本地向量服务未能启动，请检查 uv、网络和模型文件后重试"),
        );
        this.failPending();
      };
      this.child.once("error", fail);
      this.child.once("exit", fail);
      createInterface({ input: this.child.stdout }).on("line", (line) => {
        let reply: Reply;
        try {
          reply = JSON.parse(line) as Reply;
        } catch {
          return;
        }
        if (reply.ready) {
          clearTimeout(timer);
          resolve();
          return;
        }
        if (!reply.id) return;
        const pending = this.pending.get(reply.id);
        if (!pending) return;
        this.pending.delete(reply.id);
        if (reply.error || !Array.isArray(reply.vectors))
          pending.reject(new Error("本地向量推理失败，请重试"));
        else pending.resolve(reply.vectors);
      });
    });
  }
  private failPending() {
    for (const item of this.pending.values())
      item.reject(new Error("本地向量服务已停止，请重试"));
    this.pending.clear();
  }
  async start() {
    await this.ready;
  }
  async embed(
    texts: readonly string[],
    signal: AbortSignal,
  ): Promise<number[][]> {
    signal.throwIfAborted();
    await this.ready;
    signal.throwIfAborted();
    if (this.failed) throw new Error("本地向量服务不可用");
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const abort = () => {
        this.pending.delete(id);
        reject(new Error("向量请求已取消"));
      };
      signal.addEventListener("abort", abort, { once: true });
      this.pending.set(id, {
        resolve: (vectors) => {
          signal.removeEventListener("abort", abort);
          if (
            vectors.length !== texts.length ||
            !vectors[0]?.length ||
            vectors.some(
              (vector) =>
                !Array.isArray(vector) ||
                vector.length !== vectors[0]!.length ||
                vector.some(
                  (value) =>
                    typeof value !== "number" || !Number.isFinite(value),
                ),
            )
          )
            reject(new Error("本地向量模型返回结果无效"));
          else resolve(vectors);
        },
        reject: (error) => {
          signal.removeEventListener("abort", abort);
          reject(error);
        },
      });
      this.child.stdin.write(`${JSON.stringify({ id, texts })}\n`, (error) => {
        if (error) {
          this.pending.delete(id);
          signal.removeEventListener("abort", abort);
          reject(new Error("本地向量请求未能发送"));
        }
      });
    });
  }
  stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.failed = true;
    terminateTree(this.child);
    this.failPending();
  }
}

/** Owns optional ONNX workers and their downloaded models for one PAL profile. */
export class LocalEmbeddingService {
  private readonly workers = new Map<string, EmbeddingWorker>();
  private readonly installing = new Map<string, Promise<void>>();
  private writes: Promise<void> = Promise.resolve();
  constructor(
    private readonly root: string,
    private readonly runTask?: (
      title: string,
      run: (context: TaskContext) => Promise<void>,
    ) => Promise<void>,
    private readonly createWorker = (
      model: string,
      cache: string,
    ): EmbeddingWorker => new LocalEmbeddingWorker(model, cache),
  ) {}
  private async installed(): Promise<string[]> {
    const saved = await readJson<unknown>(
      join(this.root, "installed.json"),
      [],
    );
    return Array.isArray(saved)
      ? saved.filter(
          (id): id is string =>
            typeof id === "string" &&
            LOCAL_EMBEDDING_MODELS.some((model) => model.id === id),
        )
      : [];
  }
  private async disabled(): Promise<string[]> {
    const saved = await readJson<unknown>(join(this.root, "disabled.json"), []);
    return Array.isArray(saved)
      ? saved.filter((id): id is string => typeof id === "string")
      : [];
  }
  async list() {
    const [installed, disabled] = await Promise.all([
      this.installed(),
      this.disabled(),
    ]);
    return LOCAL_EMBEDDING_MODELS.map((model) => ({
      ...model,
      installed: installed.includes(model.id),
      enabled: installed.includes(model.id) && !disabled.includes(model.id),
      installing: this.installing.has(model.id),
    }));
  }
  async setEnabled(model: string, enabled: boolean) {
    if (!(await this.installed()).includes(model))
      throw new Error("请先下载本地模型");
    this.writes = this.writes
      .catch(() => {})
      .then(async () => {
        const disabled = await this.disabled();
        await writeJson(
          join(this.root, "disabled.json"),
          enabled
            ? disabled.filter((id) => id !== model)
            : [...new Set([...disabled, model])],
        );
      });
    await this.writes;
    if (!enabled) {
      this.workers.get(model)?.stop();
      this.workers.delete(model);
    }
  }
  private worker(model: string) {
    let worker = this.workers.get(model);
    if (!worker) {
      worker = this.createWorker(model, join(this.root, "models"));
      this.workers.set(model, worker);
    }
    return worker;
  }
  async install(model: string) {
    if (!LOCAL_EMBEDDING_MODELS.some((entry) => entry.id === model))
      throw new Error("不支持的本地向量模型");
    const existing = this.installing.get(model);
    if (existing) return existing;
    const run = async ({ signal }: Pick<TaskContext, "signal">) => {
      signal.throwIfAborted();
      await mkdir(this.root, { recursive: true });
      signal.throwIfAborted();
      const worker = this.worker(model);
      const abort = () => worker.stop();
      signal.addEventListener("abort", abort, { once: true });
      try {
        await worker.start();
        signal.throwIfAborted();
        await worker.embed(
          ["PAL embedding test"],
          AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
        );
        signal.throwIfAborted();
        this.writes = this.writes
          .catch(() => {})
          .then(async () => {
            signal.throwIfAborted();
            const installed = await this.installed();
            signal.throwIfAborted();
            await writeJson(join(this.root, "installed.json"), [
              ...new Set([...installed, model]),
            ]);
          });
        await this.writes;
      } catch (error) {
        worker.stop();
        if (this.workers.get(model) === worker) this.workers.delete(model);
        throw error;
      } finally {
        signal.removeEventListener("abort", abort);
      }
    };
    // The shared task service keeps installation visible after the dialog closes.
    const operation = (
      this.runTask
        ? this.runTask(model, run)
        : run({ signal: new AbortController().signal })
    ).finally(() => this.installing.delete(model));
    this.installing.set(model, operation);
    return operation;
  }
  async embed(model: string, texts: readonly string[], signal: AbortSignal) {
    if (!(await this.list()).some((item) => item.id === model && item.enabled))
      throw new Error("请先在模型设置中下载并启用本地向量模型");
    const worker = this.worker(model);
    try {
      return await worker.embed(texts, signal);
    } catch (error) {
      if (!signal.aborted) {
        worker.stop();
        this.workers.delete(model);
      }
      throw error;
    }
  }
  close() {
    for (const worker of this.workers.values()) worker.stop();
    this.workers.clear();
  }
}

interface EmbeddingWorker {
  start(): Promise<void>;
  embed(texts: readonly string[], signal: AbortSignal): Promise<number[][]>;
  stop(): void;
}
