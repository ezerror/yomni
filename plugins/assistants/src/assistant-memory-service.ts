import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join, resolve, relative, isAbsolute } from "node:path";
import { readJson, writeJson } from "./atomic-json";
import {
  ASSISTANT_MEMORY_WRITE_OPERATIONS,
  type AssistantMemoryOperation,
  type AssistantMemoryRecord,
  type AssistantMemorySettings,
} from "../shared/types";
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
type Extraction = {
  sessionId: string;
  task: Promise<unknown>;
  controller: AbortController;
};
type ExtractionResult = {
  results: Record<string, unknown>[];
  failed: boolean;
  cancelled?: boolean;
};

/** Octop Memory owns memory semantics; Yomni owns transport, models and lifecycle. */
export class AssistantMemoryService {
  private workers = new Map<string, OctopMemoryWorker>();
  private pending = new Map<string, Map<string, PendingExtraction>>();
  private pendingWrites = new Map<string, Promise<void>>();
  private scheduled = new Map<string, Promise<void>>();
  private generations = new Map<string, number>();
  private extracting = new Map<string, Extraction>();
  private failures = new Map<string, Map<string, AssistantMemoryFailure>>();
  private modelFailures = new Map<string, AssistantMemoryFailure>();
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setInterval>;
  private disposed = false;
  private stopping?: Promise<void>;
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
  private wait<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return work;
    return new Promise<T>((resolve, reject) => {
      const cleanup = () => signal.removeEventListener("abort", abort);
      const abort = () => {
        cleanup();
        reject(signal.reason);
      };
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
      work.then(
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
  private async waitExtraction(
    current: Extraction,
    signal?: AbortSignal,
  ): Promise<unknown> {
    signal?.throwIfAborted();
    const abort = () => current.controller.abort(signal?.reason);
    signal?.addEventListener("abort", abort, { once: true });
    try {
      return await current.task;
    } finally {
      signal?.removeEventListener("abort", abort);
    }
  }
  private namespace(id: string): string {
    if (!id.trim()) throw new Error("Memory requires an assistant identity");
    return createHash("sha256").update(id).digest("hex");
  }
  private location(id: string): string {
    return join(this.directory, "octop", this.namespace(id));
  }
  private async persistPending(id: string): Promise<void> {
    const previous = this.pendingWrites.get(id);
    const write = Promise.resolve(previous)
      .catch(() => {})
      .then(() => {
        const sessions = [...(this.pending.get(id)?.values() ?? [])];
        return writeJson(
          join(this.location(id), "pending.json"),
          sessions.length ? { version: 2, sessions } : null,
        );
      });
    this.pendingWrites.set(id, write);
    try {
      await write;
    } finally {
      if (this.pendingWrites.get(id) === write) this.pendingWrites.delete(id);
    }
  }
  private async updateFailure(
    id: string,
    sessionId: string,
    failure?: AssistantMemoryFailure,
  ): Promise<void> {
    const failures =
      this.failures.get(id) ?? new Map<string, AssistantMemoryFailure>();
    if (failure) failures.set(sessionId, failure);
    else failures.delete(sessionId);
    if (failures.size) this.failures.set(id, failures);
    else this.failures.delete(id);
    const remaining = [...failures.values()].at(-1);
    if (remaining) {
      this.modelFailures.set(id, remaining);
      await writeJson(join(this.location(id), "last-model-failure.json"), {
        ...remaining,
        at: new Date().toISOString(),
      });
    } else {
      this.modelFailures.delete(id);
      await rm(join(this.location(id), "last-model-failure.json"), {
        force: true,
      });
    }
  }
  async register(id: string): Promise<void> {
    await this.pendingWrites.get(id);
    const saved = await readJson<unknown>(
      join(this.location(id), "pending.json"),
      null,
    );
    const legacy = !!saved && typeof saved === "object" && "sessionId" in saved;
    const entries =
      saved &&
      typeof saved === "object" &&
      "sessions" in saved &&
      Array.isArray(saved.sessions)
        ? saved.sessions
        : legacy
          ? [saved]
          : [];
    const sessions =
      this.pending.get(id) ?? new Map<string, PendingExtraction>();
    for (const entry of entries) {
      if (
        entry &&
        typeof entry === "object" &&
        typeof entry.sessionId === "string" &&
        entry.sessionId &&
        Number.isFinite(entry.at) &&
        !sessions.has(entry.sessionId)
      )
        sessions.set(entry.sessionId, {
          sessionId: entry.sessionId,
          at: entry.at,
          lastTurnAt: Number.isFinite(entry.lastTurnAt)
            ? entry.lastTurnAt
            : entry.at,
        });
    }
    if (sessions.size) this.pending.set(id, sessions);
    if (legacy) await this.persistPending(id);
  }
  setEnabled(id: string, enabled: boolean): void {
    this.enabled.set(id, enabled);
    if (!enabled) {
      this.generations.set(id, (this.generations.get(id) ?? 0) + 1);
      this.extracting.get(id)?.controller.abort();
      this.workers.get(`${id}:background`)?.close();
    }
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
    const root = this.ports.runtimeDirectory;
    if (!root)
      throw new Error(
        "The plugin memory runtime is unavailable. Reload the plugin.",
      );
    const executable = join(
      root,
      "python",
      "python",
      process.platform === "win32" ? "python.exe" : "bin/python3",
    );
    if (!existsSync(executable))
      throw new Error(
        "The bundled memory runtime is missing. Repair or reinstall Yomni.",
      );
    worker = new OctopMemoryWorker(
      executable,
      join(root, "worker.py"),
      join(this.location(id), "memory.sqlite"),
      `yomni_${this.namespace(id).slice(0, 24)}`,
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
            signal.throwIfAborted();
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
    signal?: AbortSignal,
  ): Promise<T> {
    signal?.throwIfAborted();
    if (!exclusive)
      await this.wait(Promise.resolve(this.maintenance.get(id)), signal);
    const settings = await this.wait(this.settings(id), signal);
    if (!exclusive)
      await this.wait(Promise.resolve(this.maintenance.get(id)), signal);
    signal?.throwIfAborted();
    return this.worker(id, background).request<T>(
      operation,
      { ...input, __config: { maxTokens: settings.maxTokens || 2048 } },
      background ? 1800000 : 30000,
      signal,
    );
  }
  async request<T>(
    id: string,
    operation: AssistantMemoryOperation,
    input: Record<string, unknown> = {},
    signal?: AbortSignal,
  ): Promise<T> {
    signal?.throwIfAborted();
    if (operation === "settings_get")
      return (await this.wait(this.settings(id), signal)) as T;
    if (operation === "settings_save") {
      const current = await this.wait(this.settings(id), signal);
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
      signal?.throwIfAborted();
      await writeJson(join(this.location(id), "settings.json"), settings);
      this.changed();
      return settings as T;
    }
    if (operation === "status")
      return {
        extracting: this.extracting.has(id),
        failed: this.failures.has(id),
        ...(this.modelFailures.has(id)
          ? { failure: this.modelFailures.get(id) }
          : {}),
        pending: this.pending.has(id),
      } as T;
    if (operation === "extract")
      return (await this.extract(
        id,
        String(input.sessionId ?? ""),
        signal,
      )) as T;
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
      void gate.then(() => {
        if (this.maintenance.get(id) === gate) this.maintenance.delete(id);
      });
      let started = false;
      try {
        await this.wait(Promise.resolve(previous), signal);
        signal?.throwIfAborted();
        started = true;
        this.generations.set(id, (this.generations.get(id) ?? 0) + 1);
        this.extracting.get(id)?.controller.abort();
        this.closeWorkers(id);
        const result = await this.call<T>(
          id,
          operation,
          { ...input },
          false,
          true,
          signal,
        );
        if (operation === "forget_session") {
          const sessionId = String(input.sessionId ?? "");
          const pending = this.pending.get(id);
          pending?.delete(sessionId);
          if (!pending?.size) this.pending.delete(id);
          await this.persistPending(id);
          await this.updateFailure(id, sessionId);
        }
        return result;
      } finally {
        if (started) {
          this.closeWorkers(id);
          if (operation !== "forget_session") {
            this.failures.delete(id);
            this.modelFailures.delete(id);
          }
          this.changed();
        }
        release();
      }
    }
    const result = await this.call<T>(
      id,
      operation,
      { ...input },
      ["reconcile_documents", "entity_page_regenerate"].includes(operation),
      false,
      signal,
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
  async list(
    id: string,
    signal?: AbortSignal,
  ): Promise<AssistantMemoryEntry[]> {
    return (
      await this.call<Omit<AssistantMemoryEntry, "assistantId">[]>(
        id,
        "yomni_list",
        {},
        false,
        false,
        signal,
      )
    ).map((entry) => ({ ...entry, assistantId: id }));
  }
  async forgetSession(
    id: string,
    sessionId: string,
    signal?: AbortSignal,
  ): Promise<void> {
    signal?.throwIfAborted();
    if (!existsSync(join(this.location(id), "memory.sqlite"))) return;
    await this.request(id, "forget_session", { sessionId }, signal);
  }
  async remove(id: string): Promise<void> {
    this.setEnabled(id, false);
    this.closeWorkers(id);
    await this.extracting.get(id)?.task.catch(() => {});
    await this.scheduled.get(id)?.catch(() => {});
    await this.pendingWrites.get(id);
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
    signal?: AbortSignal,
  ): Promise<AssistantMemoryEntry> {
    if (!input.text.trim()) throw new Error("Provide the memory to save");
    const entry = await this.call<Omit<AssistantMemoryEntry, "assistantId">>(
      id,
      "yomni_save",
      { ...input, kind: input.kind ?? "note" },
      false,
      false,
      signal,
    );
    this.changed();
    return { ...entry, assistantId: id };
  }
  async delete(
    id: string,
    entryId: string,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const result = await this.call<boolean>(
      id,
      "yomni_remove",
      { id: entryId },
      false,
      false,
      signal,
    );
    this.changed();
    return result;
  }
  async search(
    id: string,
    query: string,
    options: AssistantMemorySearchOptions = {},
    signal?: AbortSignal,
  ): Promise<AssistantMemoryEntry[]> {
    if (options.limit === 0 || options.maxChars === 0) return [];
    const entries = await this.call<
      Omit<AssistantMemoryEntry, "assistantId">[]
    >(
      id,
      "yomni_search",
      { query, limit: options.limit ?? 12 },
      false,
      false,
      signal,
    );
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
    signal?: AbortSignal,
  ): Promise<string> {
    if (maxChars <= 0) return "";
    return this.call<string>(
      id,
      "yomni_recall",
      { query, maxChars, sessionId },
      false,
      false,
      signal,
    );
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
    signal?: AbortSignal,
  ): Promise<void> {
    const result = await this.call<{ duplicate?: boolean }>(
      id,
      "capture_turn",
      turn,
      false,
      false,
      signal,
    );
    // Capture can commit in Python before cancellation loses its reply. Replaying
    // that receipt must restore scheduling, without postponing an existing queue.
    if (result.duplicate && this.pending.get(id)?.has(turn.sessionId)) return;
    const settings = await this.settings(id);
    if (settings.automatic) {
      const sessions =
        this.pending.get(id) ?? new Map<string, PendingExtraction>();
      if (result.duplicate && sessions.has(turn.sessionId)) return;
      const now = Date.parse(this.ports.now?.() ?? new Date().toISOString());
      const previous = sessions.get(turn.sessionId);
      sessions.set(turn.sessionId, {
        sessionId: turn.sessionId,
        lastTurnAt: now,
        at:
          settings.trigger === "idle"
            ? now + settings.idleSeconds * 1000
            : (previous?.at ?? now + settings.intervalSeconds * 1000),
      });
      this.pending.set(id, sessions);
      await this.persistPending(id);
    }
    this.changed();
  }
  async extract(
    id: string,
    sessionId = "",
    requestSignal?: AbortSignal,
  ): Promise<unknown> {
    requestSignal?.throwIfAborted();
    const generation = this.generations.get(id) ?? 0;
    const stopped = () =>
      this.disposed ||
      this.enabled.get(id) === false ||
      (this.generations.get(id) ?? 0) !== generation;
    if (stopped()) return { results: [], failed: false, cancelled: true };
    if (sessionId) return this.extractSession(id, sessionId, requestSignal);
    const results: Record<string, unknown>[] = [];
    let failed = false;
    const handled = new Set<string>();
    const current = this.extracting.get(id);
    if (current) {
      handled.add(current.sessionId);
      try {
        const result = (await this.waitExtraction(
          current,
          requestSignal,
        )) as ExtractionResult;
        results.push(...result.results);
        failed ||= result.failed;
        if (result.cancelled || stopped())
          return { results, failed, cancelled: true };
      } catch {
        if (stopped() || requestSignal?.aborted)
          return { results, failed, cancelled: true };
        failed = true;
      }
    }
    // This is a work catalog, not the paginated conversation dashboard.
    let stored: string[];
    try {
      stored = await this.call<string[]>(
        id,
        "extraction_sessions",
        {},
        false,
        false,
        requestSignal,
      );
    } catch (error) {
      if (stopped()) return { results, failed, cancelled: true };
      throw error;
    }
    const sessions = [
      ...new Set([...stored, ...(this.pending.get(id)?.keys() ?? [])]),
    ];
    for (const session of sessions) {
      if (stopped()) return { results, failed, cancelled: true };
      if (handled.has(session)) continue;
      try {
        const result = (await this.extractSession(
          id,
          session,
          requestSignal,
        )) as ExtractionResult;
        results.push(...result.results);
        failed ||= result.failed;
        if (result.cancelled) return { results, failed, cancelled: true };
      } catch {
        if (requestSignal?.aborted) return { results, failed, cancelled: true };
        failed = true;
      }
    }
    return { results, failed };
  }
  private async extractSession(
    id: string,
    sessionId: string,
    requestSignal?: AbortSignal,
  ): Promise<unknown> {
    requestSignal?.throwIfAborted();
    const generation = this.generations.get(id) ?? 0;
    for (;;) {
      const current = this.extracting.get(id);
      if (!current) break;
      if (current.sessionId === sessionId)
        return this.waitExtraction(current, requestSignal);
      // Cancelling a queued session must not cancel the other session's model.
      await this.wait(
        current.task.catch(() => {}),
        requestSignal,
      );
    }
    requestSignal?.throwIfAborted();
    if (
      this.disposed ||
      this.enabled.get(id) === false ||
      (this.generations.get(id) ?? 0) !== generation
    )
      return { results: [], failed: false, cancelled: true };
    const controller = new AbortController();
    const { signal } = controller;
    this.modelFailures.delete(id);
    const pending = this.pending.get(id)?.get(sessionId);
    const task = (async () => {
      const result = await this.call<Record<string, unknown>>(
        id,
        "extract",
        { sessionId },
        true,
        false,
        signal,
      );
      signal.throwIfAborted();
      const failed = Boolean(result.failure_reason);
      await this.updateFailure(
        id,
        sessionId,
        failed
          ? (this.modelFailures.get(id) ?? memoryFailure(result.failure_reason))
          : undefined,
      );
      const sessions = this.pending.get(id);
      if (!failed && sessions?.get(sessionId) === pending) {
        sessions?.delete(sessionId);
        if (!sessions?.size) this.pending.delete(id);
        await this.persistPending(id);
      }
      return { results: [result], failed };
    })()
      .catch(async (error) => {
        if (signal.aborted) {
          await this.updateFailure(id, sessionId);
          return { results: [], failed: false, cancelled: true };
        }
        const failure = memoryFailure(error);
        await this.updateFailure(id, sessionId, failure);
        throw error;
      })
      .finally(() => {
        if (this.extracting.get(id)?.controller === controller)
          this.extracting.delete(id);
        this.changed();
      });
    const current = { sessionId, task, controller };
    this.extracting.set(id, current);
    this.changed();
    return this.waitExtraction(current, requestSignal);
  }
  async tick(): Promise<void> {
    if (this.disposed) return;
    for (const id of this.pending.keys()) {
      if (this.scheduled.has(id) || this.enabled.get(id) === false) continue;
      const task = this.drain(id);
      this.scheduled.set(id, task);
      void task
        .catch((error) => console.warn("Memory schedule failed", error))
        .finally(() => {
          if (this.scheduled.get(id) === task) this.scheduled.delete(id);
        });
    }
  }
  private async drain(id: string): Promise<void> {
    while (
      !this.disposed &&
      this.enabled.get(id) !== false &&
      !this.maintenance.has(id)
    ) {
      const current = this.extracting.get(id);
      if (current) {
        await current.task.catch(() => {});
        continue;
      }
      if (!(await this.settings(id)).automatic) return;
      const now = Date.parse(this.ports.now?.() ?? new Date().toISOString());
      const pending = [...(this.pending.get(id)?.values() ?? [])]
        .filter(
          (item) =>
            item.at <= now && !this.failures.get(id)?.has(item.sessionId),
        )
        .sort((left, right) => left.at - right.at)[0];
      if (!pending) return;
      try {
        const result = (await this.extractSession(
          id,
          pending.sessionId,
        )) as ExtractionResult;
        if (result.cancelled) return;
      } catch {
        // This session retains its evidence and failure; continue other due sessions.
      }
    }
  }
  private closeWorkers(id: string): void {
    for (const key of [`${id}:foreground`, `${id}:background`]) {
      this.workers.get(key)?.close();
      this.workers.delete(key);
    }
  }
  dispose(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.disposed = true;
    clearInterval(this.timer);
    const extractions = [...this.extracting.values()];
    for (const extraction of extractions) extraction.controller.abort();
    const workers = [...this.workers.values()];
    for (const worker of workers) worker.close();
    this.workers.clear();
    this.listeners.clear();
    this.stopping = Promise.all([
      ...workers.map((worker) => worker.waitForClose()),
      ...extractions.map((extraction) => extraction.task.catch(() => {})),
      ...[...this.scheduled.values()].map((task) => task.catch(() => {})),
      ...this.pendingWrites.values(),
    ]).then(() => {});
    return this.stopping;
  }
}
