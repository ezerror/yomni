import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join, resolve, relative, isAbsolute } from "node:path";
import { readJson, writeJson } from "../infrastructure/atomic-json";
import {
  ASSISTANT_MEMORY_WRITE_OPERATIONS,
  type AssistantMemoryOperation,
  type AssistantMemoryRecord,
  type AssistantMemorySettings,
} from "@anypal/contracts";
import {
  OctopMemoryWorker,
  type MemoryModelRequest,
} from "./octop-memory-worker";
import {
  memoryFailure,
  type AssistantMemoryFailure,
} from "./assistant-memory-errors";

export type AssistantMemorySource = AssistantMemoryRecord["source"];
export type AssistantMemoryKind = AssistantMemoryRecord["kind"];
export type AssistantMemoryEntry = AssistantMemoryRecord;
export interface AssistantMemoryInput {
  id?: string;
  text: string;
  kind?: AssistantMemoryKind;
  source?: AssistantMemorySource;
}
export interface AssistantMemorySearchOptions {
  limit?: number;
  maxChars?: number;
}
export interface AssistantMemoryPorts {
  runtimeDirectory?: string;
  workspace?: (id: string) => string;
  model?: (
    id: string,
    request: MemoryModelRequest,
    settings: AssistantMemorySettings,
    signal: AbortSignal,
  ) => Promise<string>;
  now?: () => string;
  id?: () => string;
}
const DEFAULTS: AssistantMemorySettings = {
  automatic: true,
  trigger: "idle",
  idleSeconds: 300,
  intervalSeconds: 21600,
  selection: null,
  maxTokens: 2048,
  lightTimeoutSeconds: 120,
  heavyTimeoutSeconds: 300,
  thinking: "auto",
  extraBody: {},
  maxRetries: 2,
  retryBackoffSeconds: 1,
  proactive: {
    enabled: false,
    activeStart: "09:00",
    activeEnd: "22:00",
    minIntervalHours: 5,
    maxIntervalHours: 24,
  },
};
type PendingExtraction = { sessionId: string; at: number; lastTurnAt: number };

/** Octop Memory owns memory semantics; PAL owns transport, models and lifecycle. */
export class AssistantMemoryService {
  private workers = new Map<string, OctopMemoryWorker>();
  private pending = new Map<string, PendingExtraction>();
  private extracting = new Map<string, Promise<unknown>>();
  private failures = new Map<string, boolean>();
  private modelFailures = new Map<string, AssistantMemoryFailure>();
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setInterval>;
  private disposed = false;
  private maintenance = new Map<string, Promise<void>>();
  private enabled = new Map<string, boolean>();
  constructor(
    private readonly directory: string,
    private readonly ports: AssistantMemoryPorts = {},
  ) {
    this.timer = setInterval(() => {
      void this.tick().catch((error) =>
        console.warn("Memory schedule failed", error),
      );
    }, 10000);
    this.timer.unref();
  }
  onChanged(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private changed(): void {
    for (const listener of this.listeners) listener();
  }
  private namespace(id: string): string {
    if (!id.trim()) throw new Error("Memory requires an assistant identity");
    return createHash("sha256").update(id).digest("hex");
  }
  private location(id: string): string {
    return join(this.directory, "octop", this.namespace(id));
  }
  async register(id: string): Promise<void> {
    const saved = await readJson<PendingExtraction | null>(
      join(this.location(id), "pending.json"),
      null,
    );
    if (
      saved &&
      Number.isFinite(saved.at) &&
      typeof saved.sessionId === "string"
    )
      this.pending.set(id, saved);
  }
  setEnabled(id: string, enabled: boolean): void {
    this.enabled.set(id, enabled);
    if (!enabled) this.workers.get(`${id}:background`)?.close();
  }
  async settings(id: string): Promise<AssistantMemorySettings> {
    const saved = await readJson<Partial<AssistantMemorySettings>>(
      join(this.location(id), "settings.json"),
      {},
    );
    return {
      ...DEFAULTS,
      ...saved,
      proactive: { ...DEFAULTS.proactive, ...saved.proactive },
    };
  }
  private worker(id: string, background = false): OctopMemoryWorker {
    if (this.disposed) throw new Error("Memory is closed");
    const key = `${id}:${background ? "background" : "foreground"}`;
    let worker = this.workers.get(key);
    if (worker && !worker.stopped) return worker;
    const root =
      this.ports.runtimeDirectory ??
      resolve(
        process.cwd(),
        existsSync("memory-runtime")
          ? "memory-runtime"
          : "apps/desktop/memory-runtime",
      );
    const executable = join(
      root,
      "python",
      "python",
      process.platform === "win32" ? "python.exe" : "bin/python3",
    );
    if (!existsSync(executable))
      throw new Error(
        "The bundled memory runtime is missing. Repair or reinstall PAL.",
      );
    worker = new OctopMemoryWorker(
      executable,
      join(root, "worker.py"),
      join(this.location(id), "memory.sqlite"),
      `pal_${this.namespace(id).slice(0, 24)}`,
      this.ports.workspace?.(id) ?? join(this.location(id), "workspace"),
      async (request, signal) => {
        if (!this.ports.model) {
          this.modelFailures.set(id, { reason: "configuration" });
          throw new Error(
            "Configure a memory model before extracting memories",
          );
        }
        const settings = await this.settings(id);
        const timeout =
          request.tier === "heavy"
            ? settings.heavyTimeoutSeconds || 300
            : settings.lightTimeoutSeconds || 120;
        const callSignal = AbortSignal.any([
          signal,
          AbortSignal.timeout(timeout * 1000),
        ]);
        let last: unknown;
        for (let attempt = 0; attempt <= settings.maxRetries; attempt++) {
          callSignal.throwIfAborted();
          try {
            return await this.ports.model(id, request, settings, callSignal);
          } catch (error) {
            last = error;
          }
          if (attempt < settings.maxRetries)
            await new Promise<void>((done, reject) => {
              const timer = setTimeout(
                finish,
                settings.retryBackoffSeconds * 1000 * (attempt + 1),
              );
              function finish() {
                callSignal.removeEventListener("abort", abort);
                done();
              }
              function abort() {
                clearTimeout(timer);
                callSignal.removeEventListener("abort", abort);
                reject(callSignal.reason);
              }
              callSignal.addEventListener("abort", abort, { once: true });
              if (callSignal.aborted) abort();
            });
        }
        const failure = memoryFailure(last);
        this.modelFailures.set(id, failure);
        await writeJson(join(this.location(id), "last-model-failure.json"), {
          ...failure,
          at: new Date().toISOString(),
        });
        console.warn("[Assistant memory model]", failure);
        throw last;
      },
    );
    this.workers.set(key, worker);
    return worker;
  }
  private async call<T>(
    id: string,
    operation: string,
    input: Record<string, unknown> = {},
    background = false,
    exclusive = false,
  ): Promise<T> {
    if (!exclusive) await this.maintenance.get(id);
    const settings = await this.settings(id);
    if (!exclusive) await this.maintenance.get(id);
    return this.worker(id, background).request<T>(
      operation,
      { ...input, __config: { maxTokens: settings.maxTokens || 2048 } },
      background ? 1800000 : 30000,
    );
  }
  async request<T>(
    id: string,
    operation: AssistantMemoryOperation,
    input: Record<string, unknown> = {},
  ): Promise<T> {
    if (operation === "settings_get") return (await this.settings(id)) as T;
    if (operation === "settings_save") {
      const current = await this.settings(id);
      if (
        input.proactive !== undefined &&
        (!input.proactive ||
          typeof input.proactive !== "object" ||
          Array.isArray(input.proactive))
      )
        throw new Error("Check the proactive care settings");
      const settings = {
        ...current,
        ...input,
        proactive: {
          ...current.proactive,
          ...(input.proactive as Partial<AssistantMemorySettings["proactive"]>),
        },
      } as AssistantMemorySettings;
      if (
        typeof settings.automatic !== "boolean" ||
        !["idle", "interval"].includes(settings.trigger) ||
        ![settings.idleSeconds, settings.intervalSeconds].every(
          (number) => Number.isSafeInteger(number) && number >= 1,
        ) ||
        ![
          settings.maxTokens,
          settings.lightTimeoutSeconds,
          settings.heavyTimeoutSeconds,
        ].every((number) => Number.isSafeInteger(number) && number >= 0) ||
        !["auto", "on", "off"].includes(settings.thinking) ||
        !settings.extraBody ||
        typeof settings.extraBody !== "object" ||
        Array.isArray(settings.extraBody) ||
        (settings.selection !== null &&
          (!settings.selection ||
            ![
              settings.selection.profileId,
              settings.selection.model,
              settings.selection.reasoningEffort,
            ].every(
              (value) => typeof value === "string" && value.trim().length > 0,
            ))) ||
        settings.maxTokens > 65536 ||
        settings.lightTimeoutSeconds > 3600 ||
        settings.heavyTimeoutSeconds > 3600 ||
        !Number.isInteger(settings.maxRetries) ||
        settings.maxRetries < 0 ||
        settings.maxRetries > 5 ||
        !Number.isFinite(settings.retryBackoffSeconds) ||
        settings.retryBackoffSeconds < 0 ||
        settings.retryBackoffSeconds > 60 ||
        typeof settings.proactive?.enabled !== "boolean" ||
        !/^\d{2}:\d{2}$/.test(settings.proactive.activeStart) ||
        !/^\d{2}:\d{2}$/.test(settings.proactive.activeEnd) ||
        ![
          settings.proactive.minIntervalHours,
          settings.proactive.maxIntervalHours,
        ].every(
          (number) => Number.isFinite(number) && number >= 1 && number <= 8760,
        ) ||
        settings.proactive.maxIntervalHours <
          settings.proactive.minIntervalHours ||
        [settings.proactive.activeStart, settings.proactive.activeEnd].some(
          (value) => {
            const [hour, minute] = value.split(":").map(Number);
            return hour! > 23 || minute! > 59;
          },
        )
      )
        throw new Error("Check the memory settings and try again");
      await writeJson(join(this.location(id), "settings.json"), settings);
      this.changed();
      return settings as T;
    }
    if (operation === "status")
      return {
        extracting: this.extracting.has(id),
        failed: this.failures.get(id) ?? false,
        ...(this.modelFailures.has(id)
          ? { failure: this.modelFailures.get(id) }
          : {}),
        pending: this.pending.has(id),
      } as T;
    if (operation === "extract")
      return (await this.extract(id, String(input.sessionId ?? ""))) as T;
    if (
      [
        "storage_restore",
        "portable_import",
        "storage_optimize",
        "forget_session",
      ].includes(operation)
    ) {
      const previous = this.maintenance.get(id);
      let release!: () => void;
      const wait = new Promise<void>((done) => {
        release = done;
      });
      const gate = Promise.resolve(previous).then(() => wait);
      this.maintenance.set(id, gate);
      await previous;
      this.closeWorkers(id);
      try {
        return await this.call<T>(id, operation, { ...input }, false, true);
      } finally {
        this.closeWorkers(id);
        release();
        if (this.maintenance.get(id) === gate) this.maintenance.delete(id);
        this.failures.delete(id);
        this.modelFailures.delete(id);
        this.changed();
      }
    }
    const result = await this.call<T>(
      id,
      operation,
      { ...input },
      ["reconcile_documents", "entity_page_regenerate"].includes(operation),
    );
    if (["storage_restore", "portable_import"].includes(operation))
      this.closeWorkers(id);
    if (
      (ASSISTANT_MEMORY_WRITE_OPERATIONS as readonly string[]).includes(
        operation,
      )
    )
      this.changed();
    return result;
  }
  async list(id: string): Promise<AssistantMemoryEntry[]> {
    return (
      await this.call<Omit<AssistantMemoryEntry, "assistantId">[]>(
        id,
        "pal_list",
      )
    ).map((entry) => ({ ...entry, assistantId: id }));
  }
  async forgetSession(id: string, sessionId: string): Promise<void> {
    if (!existsSync(join(this.location(id), "memory.sqlite"))) return;
    await this.request(id, "forget_session", { sessionId });
    if (this.pending.get(id)?.sessionId === sessionId) this.pending.delete(id);
    await writeJson(
      join(this.location(id), "pending.json"),
      this.pending.get(id) ?? null,
    );
  }
  async remove(id: string): Promise<void> {
    this.setEnabled(id, false);
    this.closeWorkers(id);
    await this.extracting.get(id)?.catch(() => {});
    await this.maintenance.get(id);
    this.pending.delete(id);
    this.failures.delete(id);
    this.modelFailures.delete(id);
    const root = resolve(this.directory, "octop");
    const target = resolve(this.location(id));
    const child = relative(root, target);
    if (!child || child.startsWith("..") || isAbsolute(child))
      throw new Error("Invalid assistant memory directory");
    // Windows may hold SQLite mappings briefly after terminating the worker.
    await rm(target, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
    this.changed();
  }
  async upsert(
    id: string,
    input: AssistantMemoryInput,
  ): Promise<AssistantMemoryEntry> {
    if (!input.text.trim()) throw new Error("Provide the memory to save");
    const entry = await this.call<Omit<AssistantMemoryEntry, "assistantId">>(
      id,
      "pal_save",
      { ...input, kind: input.kind ?? "note" },
    );
    this.changed();
    return { ...entry, assistantId: id };
  }
  async delete(id: string, entryId: string): Promise<boolean> {
    const result = await this.call<boolean>(id, "pal_remove", { id: entryId });
    this.changed();
    return result;
  }
  async search(
    id: string,
    query: string,
    options: AssistantMemorySearchOptions = {},
  ): Promise<AssistantMemoryEntry[]> {
    if (options.limit === 0 || options.maxChars === 0) return [];
    const entries = await this.call<
      Omit<AssistantMemoryEntry, "assistantId">[]
    >(id, "pal_search", { query, limit: options.limit ?? 12 });
    let used = 0;
    return entries
      .filter((entry) => {
        used += entry.text.length;
        return used <= (options.maxChars ?? Infinity);
      })
      .map((entry) => ({ ...entry, assistantId: id }));
  }
  async context(
    id: string,
    query: string,
    maxChars: number,
    sessionId?: string,
  ): Promise<string> {
    if (maxChars <= 0) return "";
    return this.call<string>(id, "pal_recall", { query, maxChars, sessionId });
  }
  async capture(
    id: string,
    turn: {
      runId: string;
      sessionId: string;
      user: string;
      assistant: string;
      userAt?: string;
      assistantAt?: string;
    },
  ): Promise<void> {
    const result = await this.call<{ duplicate?: boolean }>(
      id,
      "capture_turn",
      turn,
    );
    if (result.duplicate) return;
    const settings = await this.settings(id);
    if (settings.automatic) {
      const now = Date.parse(this.ports.now?.() ?? new Date().toISOString());
      const previous = this.pending.get(id);
      this.pending.set(id, {
        sessionId: turn.sessionId,
        lastTurnAt: now,
        at:
          settings.trigger === "idle"
            ? now + settings.idleSeconds * 1000
            : (previous?.at ?? now + settings.intervalSeconds * 1000),
      });
      await writeJson(
        join(this.location(id), "pending.json"),
        this.pending.get(id),
      );
    }
    this.changed();
  }
  async extract(id: string, sessionId = ""): Promise<unknown> {
    if (this.extracting.has(id)) return this.extracting.get(id);
    this.modelFailures.delete(id);
    const pending = this.pending.get(id);
    const task = (async () => {
      const records = await this.call<{ items: { session_id: string }[] }>(
        id,
        "conversation_records",
      );
      const sessions = sessionId
        ? [sessionId]
        : [...new Set(records.items.map((item) => item.session_id))];
      const results = [];
      for (const session of sessions)
        results.push(
          await this.call<Record<string, unknown>>(
            id,
            "extract",
            { sessionId: session },
            true,
          ),
        );
      const failed = results.some((item) => Boolean(item.failure_reason));
      this.failures.set(id, failed);
      if (failed && !this.modelFailures.has(id)) {
        this.modelFailures.set(
          id,
          memoryFailure(
            results.find((item) => item.failure_reason)?.failure_reason,
          ),
        );
      }
      if (failed)
        await writeJson(join(this.location(id), "last-model-failure.json"), {
          ...this.modelFailures.get(id),
          at: new Date().toISOString(),
        });
      if (!failed) {
        this.modelFailures.delete(id);
        await rm(join(this.location(id), "last-model-failure.json"), {
          force: true,
        });
      }
      if (!failed && this.pending.get(id) === pending) {
        this.pending.delete(id);
        await writeJson(join(this.location(id), "pending.json"), null);
      }
      return { results, failed };
    })()
      .catch(async (error) => {
        const failure = memoryFailure(error);
        this.failures.set(id, true);
        this.modelFailures.set(id, failure);
        await writeJson(join(this.location(id), "last-model-failure.json"), {
          ...failure,
          at: new Date().toISOString(),
        });
        throw error;
      })
      .finally(() => {
        this.extracting.delete(id);
        this.changed();
      });
    this.extracting.set(id, task);
    this.changed();
    return task;
  }
  async tick(): Promise<void> {
    for (const [id, pending] of this.pending) {
      if (
        pending.at <=
          Date.parse(this.ports.now?.() ?? new Date().toISOString()) &&
        this.enabled.get(id) !== false &&
        (await this.settings(id)).automatic &&
        !this.extracting.has(id) &&
        !this.failures.get(id) &&
        !this.maintenance.has(id)
      ) {
        void this.extract(id).catch(() => {
          this.failures.set(id, true);
          this.changed();
        });
      }
    }
  }
  async proactiveDue(id: string, now: string, last?: string): Promise<boolean> {
    const settings = await this.settings(id);
    if (!settings.proactive.enabled) return false;
    const date = new Date(now);
    const minute = date.getHours() * 60 + date.getMinutes();
    const minutes = (value: string) => {
      const [hour, minute] = value.split(":").map(Number);
      return hour! * 60 + minute!;
    };
    const start = minutes(settings.proactive.activeStart),
      end = minutes(settings.proactive.activeEnd);
    if (
      start !== end &&
      (start < end
        ? minute < start || minute >= end
        : minute < start && minute >= end)
    )
      return false;
    const { items } = await this.call<{
      items: { created_at: string; intensity: number }[];
    }>(id, "list_episodes", { limit: 5 });
    if (!items.length) return false;
    const hours = items.some((item) => item.intensity >= 4)
      ? settings.proactive.minIntervalHours
      : settings.proactive.maxIntervalHours;
    const previous = Date.parse(last ?? items[0]!.created_at);
    return (
      Number.isFinite(previous) && date.getTime() - previous >= hours * 3600000
    );
  }
  private closeWorkers(id: string): void {
    for (const key of [`${id}:foreground`, `${id}:background`]) {
      this.workers.get(key)?.close();
      this.workers.delete(key);
    }
  }
  dispose(): void {
    this.disposed = true;
    clearInterval(this.timer);
    for (const worker of this.workers.values()) worker.close();
    this.workers.clear();
    this.listeners.clear();
  }
}
