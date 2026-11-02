import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { TaskContext } from "@anypal/contracts/plugin";
import type { LocalEmbeddingModel } from "@anypal/contracts/local-embeddings";
import { readJson, writeJson } from "./atomic-json";
import { LOCAL_EMBEDDING_MODELS } from "./catalog";
import { LocalEmbeddingWorker, type EmbeddingWorker } from "./embedding-worker";
const ids = z.array(z.string());
export class LocalEmbeddingsOwner {
  private readonly workers = new Map<string, EmbeddingWorker>();
  private readonly installing = new Map<string, Promise<void>>();
  private readonly closingWorkers = new Set<Promise<void>>();
  private readonly controller = new AbortController();
  private writes: Promise<void> = Promise.resolve();
  private closed = false;
  private closePromise: Promise<void> | undefined;
  private readonly workerFailures: unknown[] = [];
  readonly signal: AbortSignal;
  constructor(
    private readonly root: string,
    activation: AbortSignal,
    private readonly changed: () => void,
    private readonly createWorker = (
      model: string,
      cache: string,
    ): EmbeddingWorker => new LocalEmbeddingWorker(model, cache),
  ) {
    this.signal = AbortSignal.any([activation, this.controller.signal]);
    this.signal.addEventListener(
      "abort",
      () => {
        for (const worker of this.workers.values()) this.stop(worker);
        this.workers.clear();
      },
      { once: true },
    );
  }
  private assertOpen() {
    if (this.closed) throw new Error("Local embedding owner is closed");
    this.signal.throwIfAborted();
  }
  private stop(worker: EmbeddingWorker): Promise<void> {
    const stopping = worker.stop();
    this.closingWorkers.add(stopping);
    void stopping
      .finally(() => this.closingWorkers.delete(stopping))
      .catch((error) => this.workerFailures.push(error));
    return stopping;
  }
  private async installed() {
    return ids.parse(
      await readJson<unknown>(join(this.root, "installed.json"), []),
    );
  }
  private async disabled() {
    return ids.parse(
      await readJson<unknown>(join(this.root, "disabled.json"), []),
    );
  }
  async list(): Promise<readonly LocalEmbeddingModel[]> {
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
  private worker(model: string): EmbeddingWorker {
    this.assertOpen();
    let worker = this.workers.get(model);
    if (!worker) {
      worker = this.createWorker(model, join(this.root, "models"));
      this.workers.set(model, worker);
    }
    return worker;
  }
  private write(callback: () => Promise<void>): Promise<void> {
    const pending = this.writes.catch(() => {}).then(callback);
    this.writes = pending;
    return pending;
  }
  async setEnabled(model: string, enabled: boolean): Promise<void> {
    this.assertOpen();
    await this.write(async () => {
      if (!(await this.installed()).includes(model))
        throw new Error("Download this local model before enabling it");
      const disabled = await this.disabled();
      await writeJson(
        join(this.root, "disabled.json"),
        enabled
          ? disabled.filter((id) => id !== model)
          : [...new Set([...disabled, model])],
      );
    });
    if (!enabled) {
      const worker = this.workers.get(model);
      this.workers.delete(model);
      if (worker) await this.stop(worker);
    }
    this.changed();
  }
  install(model: string, task: TaskContext): Promise<void> {
    this.assertOpen();
    if (!LOCAL_EMBEDDING_MODELS.some((item) => item.id === model))
      throw new Error("Choose a supported local embedding model");
    const existing = this.installing.get(model);
    if (existing) return existing;
    const signal = AbortSignal.any([this.signal, task.signal]);
    const run = (async () => {
      signal.throwIfAborted();
      await mkdir(this.root, { recursive: true });
      signal.throwIfAborted();
      const worker = this.worker(model);
      const abort = () => {
        void this.stop(worker).catch(() => {});
      };
      signal.addEventListener("abort", abort, { once: true });
      try {
        task.update({
          completed: 0,
          message:
            "Preparing local embedding runtime and downloading model files",
        });
        await worker.start();
        signal.throwIfAborted();
        task.update({
          completed: 0,
          message: "Verifying local embedding model",
        });
        await worker.embed(
          ["PAL embedding test"],
          AbortSignal.any([signal, AbortSignal.timeout(120000)]),
        );
        await this.write(async () => {
          signal.throwIfAborted();
          const installed = await this.installed();
          signal.throwIfAborted();
          await writeJson(join(this.root, "installed.json"), [
            ...new Set([...installed, model]),
          ]);
        });
      } catch (error) {
        await this.stop(worker);
        if (this.workers.get(model) === worker) this.workers.delete(model);
        throw error;
      } finally {
        signal.removeEventListener("abort", abort);
      }
    })().finally(() => {
      this.installing.delete(model);
      this.changed();
    });
    this.installing.set(model, run);
    this.changed();
    return run;
  }
  async embed(
    model: string,
    texts: readonly string[],
    signal: AbortSignal,
  ): Promise<number[][]> {
    this.assertOpen();
    if (!(await this.list()).some((item) => item.id === model && item.enabled))
      throw new Error(
        "Download and enable this local embedding model in model settings",
      );
    const worker = this.worker(model);
    const requestSignal = AbortSignal.any([
      this.signal,
      signal,
      AbortSignal.timeout(120000),
    ]);
    try {
      return await worker.embed(texts, requestSignal);
    } catch (error) {
      if (!requestSignal.aborted) {
        await this.stop(worker);
        if (this.workers.get(model) === worker) this.workers.delete(model);
      }
      throw error;
    }
  }
  async flush(): Promise<void> {
    await this.writes;
  }
  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    this.controller.abort(new Error("Local embedding owner closed"));
    this.closePromise = (async () => {
      await Promise.allSettled([
        ...this.installing.values(),
        ...this.closingWorkers,
      ]);
      await this.flush();
      if (this.workerFailures.length)
        throw new AggregateError(
          this.workerFailures,
          "Local embedding workers did not close cleanly",
        );
    })();
    return this.closePromise;
  }
}
