import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { nextOccurrence, type Recurrence } from "./recurrence";
import type {
  RunExecutionTarget as ScheduledRunTarget,
  RunSchedulingOperations as PluginSchedulingApi,
} from "@yomni/contracts/run-execution";
import type { CompletedRunObservation } from "@yomni/plugin-sdk/agent";
import { CONVERSATION_INPUT_BUSY, reportedModelConnectionError, type ModelConnectionError } from "@yomni/contracts";

export interface ScheduledJob {
  id: string;
  title: string;
  prompt: string;
  target: ScheduledRunTarget;
  nextAt: number;
  intervalMs?: number;
  recurrence?: Recurrence;
  /** Task-created conversations never reuse an unrelated user conversation. */
  ownedConversation?: boolean;
  newConversationEachRun?: boolean;
  /** A user's once-only, text-only message, with its originally confirmed scope. */
  chatMessage?: { owner: string; originalSessionId: string; requestedAt: string };
  status:
    | "active"
    | "paused"
    | "dispatching"
    | "running"
    | "completed"
    | "error";
  runId?: string;
  error?: string;
  modelIssue?: ModelConnectionError;
  uncertain?: boolean;
  earlyCompletions?: { runId: string; outcome: string; at: number }[];
  history: {
    at: number;
    outcome: string;
    runId?: string;
    startedAt?: number;
    finishedAt?: number;
    durationMs?: number;
    sessionId?: string;
    modelIssue?: ModelConnectionError;
  }[];
}
export class ScheduleStore {
  private jobs: ScheduledJob[] = [];
  private queue = Promise.resolve();
  constructor(private readonly path: string) {}
  async initialize() {
    await mkdir(dirname(this.path), { recursive: true });
    try {
      this.jobs = JSON.parse(await readFile(this.path, "utf8"));
      if (!Array.isArray(this.jobs))
        throw new Error("Invalid schedule storage");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await this.update((jobs) => {
      for (const job of jobs)
        if (["running", "dispatching"].includes(job.status)) {
          job.status = "paused";
          job.uncertain = true;
          job.error =
            "Previous execution outcome is uncertain; inspect the conversation before resuming";
        }
    });
  }
  async list() {
    await this.queue;
    return structuredClone(this.jobs);
  }
  update<T>(change: (jobs: ScheduledJob[]) => T): Promise<T> {
    const operation = this.queue.then(async () => {
      const next = structuredClone(this.jobs);
      const result = change(next);
      const temporary = `${this.path}.${randomUUID()}.tmp`;
      await writeFile(temporary, JSON.stringify(next), "utf8");
      await rename(temporary, this.path);
      this.jobs = next;
      return result;
    });
    this.queue = operation.then(
      () => {},
      () => {},
    );
    return operation;
  }
}

export async function dispatchDue(
  store: ScheduleStore,
  start: (job: ScheduledJob) => Promise<{ runId: string }>,
  signal: AbortSignal,
  now = Date.now(),
) {
  for (const snapshot of await store.list()) {
    signal.throwIfAborted();
    if (snapshot.status !== "active" || snapshot.nextAt > now) continue;
    const job = await store.update((jobs) => {
      const item = jobs.find((job) => job.id === snapshot.id);
      if (!item || item.status !== "active" || item.nextAt > now) return;
      if (item.chatMessage && item.target.sessionId && jobs.some((job) =>
        job.id !== item.id && job.chatMessage && job.target.sessionId === item.target.sessionId &&
        ["dispatching", "running"].includes(job.status),
      )) return;
      item.status = "dispatching";
      item.earlyCompletions = [];
      delete item.error;
      delete item.modelIssue;
      return structuredClone(item);
    });
    if (!job) continue;
    let dispatchedRunId: string | undefined;
    try {
      signal.throwIfAborted();
      const result = await start(job);
      dispatchedRunId = result.runId;
      await store.update((jobs) => {
        const item = jobs.find((item) => item.id === job.id);
        if (!item) return;
        item.runId = result.runId;
        item.status = "running";
        item.history = [
          ...item.history,
          {
            at: now,
            startedAt: now,
            sessionId: item.target.sessionId,
            outcome: "started",
            runId: result.runId,
          },
        ].slice(-30);
        const early = item.earlyCompletions?.find(
          (event) => event.runId === result.runId,
        );
        delete item.earlyCompletions;
        if (early) finishJob(item, early.outcome, early.at);
      });
    } catch (error) {
      await store.update((jobs) => {
        const item = jobs.find((item) => item.id === job.id);
        if (!item) return;
        if (item.chatMessage && !dispatchedRunId && String(error).includes(`${CONVERSATION_INPUT_BUSY}:`)) {
          item.status = "active";
          delete item.earlyCompletions;
          return;
        }
        item.status = "error";
        if (dispatchedRunId) {
          item.runId = dispatchedRunId;
          item.uncertain = true;
        }
        item.error = String(error);
        const modelIssue = reportedModelConnectionError(item.error);
        if (modelIssue) item.modelIssue = modelIssue;
        item.history = [
          ...item.history,
          { at: now, outcome: "dispatch failed", ...(modelIssue ? { modelIssue } : {}) },
        ].slice(-30);
      });
    }
  }
}

function finishJob(job: ScheduledJob, outcome: string, now: number, modelIssue?: ModelConnectionError) {
  const keepPaused = job.status === "paused" && !job.uncertain;
  const start = [...job.history]
    .reverse()
    .find(
      (record) => record.runId === job.runId && record.outcome === "started",
    );
  job.history = [
    ...job.history,
    {
      at: now,
      finishedAt: now,
      ...(start
        ? {
            startedAt: start.startedAt ?? start.at,
            durationMs: Math.max(0, now - (start.startedAt ?? start.at)),
          }
        : {}),
      sessionId: job.target.sessionId,
      outcome,
      ...(modelIssue ? { modelIssue } : {}),
      runId: job.runId,
    },
  ].slice(-30);
  delete job.runId;
  delete job.uncertain;
  delete job.earlyCompletions;
  delete job.error;
  delete job.modelIssue;
  if (modelIssue) job.modelIssue = modelIssue;
  const calendarNext = job.recurrence
    ? nextOccurrence(job.recurrence, now)
    : undefined;
  if (calendarNext !== undefined) job.nextAt = calendarNext;
  else if (job.intervalMs)
    job.nextAt +=
      (Math.floor(Math.max(0, now - job.nextAt) / job.intervalMs) + 1) *
      job.intervalMs;
  if (keepPaused) return;
  job.status =
    modelIssue === "MODEL_CONNECTION_RETIRED"
      ? "error"
      : job.intervalMs || calendarNext !== undefined
      ? "active"
      : outcome === "completed"
        ? "completed"
        : "error";
  if (job.status === "error") job.error = `Run ${outcome}`;
}

export async function recordCompletion(
  store: ScheduleStore,
  event: Pick<
    CompletedRunObservation,
    "projectId" | "sessionId" | "runId" | "outcome"
  >,
  now = Date.now(),
) {
  const matches = (job: ScheduledJob) =>
    job.target.projectId === event.projectId &&
    job.target.sessionId === event.sessionId;
  const snapshot = await store.list();
  if (
    !snapshot.some(
      (job) =>
        matches(job) &&
        (job.runId === event.runId || job.status === "dispatching"),
    )
  )
    return;
  await store.update((jobs) => {
    const job = jobs.find((job) => matches(job) && job.runId === event.runId);
    if (job) {
      finishJob(job, event.outcome ?? "completed", now);
      return;
    }
    const pending = jobs.find(
      (job) => matches(job) && job.status === "dispatching",
    );
    if (pending)
      pending.earlyCompletions = [
        ...(pending.earlyCompletions ?? []),
        { runId: event.runId, outcome: event.outcome ?? "completed", at: now },
      ].slice(-8);
  });
}

export async function reconcileRuns(
  store: ScheduleStore,
  inspect: PluginSchedulingApi["inspect"],
  signal: AbortSignal,
  inspectMessage?: (job: ScheduledJob, signal: AbortSignal) => ReturnType<PluginSchedulingApi["inspect"]>,
) {
  for (const snapshot of await store.list()) {
    if (!snapshot.runId) continue;
    signal.throwIfAborted();
    let state: Awaited<ReturnType<PluginSchedulingApi["inspect"]>>;
    try {
      state = snapshot.chatMessage && inspectMessage
        ? await inspectMessage(snapshot, signal)
        : await inspect(snapshot.target, snapshot.runId);
    } catch {
      continue; /* Disabled/deleted scope cannot authorize a retry. */
    }
    if (["completed", "failed", "cancelled"].includes(state.outcome)) {
      await store.update((jobs) => {
        const job = jobs.find(
          (job) => job.id === snapshot.id && job.runId === snapshot.runId,
        );
        if (job) finishJob(job, state.outcome, Date.now(), state.modelIssue);
      });
    } else if (
      !state.busy &&
      state.outcome !== "running" &&
      !snapshot.uncertain
    ) {
      await store.update((jobs) => {
        const job = jobs.find(
          (job) => job.id === snapshot.id && job.runId === snapshot.runId,
        );
        if (job) {
          job.status = "paused";
          job.uncertain = true;
          job.error =
            "Previous run was interrupted or its outcome is unknown; review before recovering";
        }
      });
    }
  }
}

export async function recoverJob(
  store: ScheduleStore,
  id: string | undefined,
  projectId: string | undefined,
  inspect: PluginSchedulingApi["inspect"],
  inspectMessage?: (job: ScheduledJob) => ReturnType<PluginSchedulingApi["inspect"]>,
) {
  const before = (await store.list()).find(
    (job) => job.id === id && job.target.projectId === projectId,
  );
  if (!before || !before.uncertain)
    throw new Error("Task does not need recovery");
  const state = before.chatMessage && inspectMessage ? await inspectMessage(before) : await inspect(before.target, before.runId);
  if (state.busy || state.outcome === "running")
    throw new Error(
      "Conversation still has a live run; recover after it finishes",
    );
  return store.update((jobs) => {
    const job = jobs.find(
      (job) => job.id === id && job.target.projectId === projectId,
    );
    if (
      !job ||
      job.runId !== before.runId ||
      job.status !== before.status ||
      !job.uncertain
    )
      throw new Error("Task changed during recovery; refresh");
    job.history = [
      ...job.history,
      { at: Date.now(), outcome: "Recovery acknowledged", runId: job.runId },
    ].slice(-30);
    delete job.runId;
    delete job.uncertain;
    delete job.error;
    delete job.earlyCompletions;
    job.status = "active";
    job.nextAt = Math.max(job.nextAt, Date.now());
    return { job };
  });
}

export function updateJob(
  store: ScheduleStore,
  action: string,
  id: string | undefined,
  projectId: string | undefined,
) {
  return store.update((jobs) => {
    const job = jobs.find(
      (job) => job.id === id && job.target.projectId === projectId,
    );
    if (!job) throw new Error("Scheduled task not found");
    if (job.status === "dispatching")
      throw new Error("Dispatch is in progress; retry shortly");
    if (action === "remove") {
      jobs.splice(jobs.indexOf(job), 1);
      return { removed: job.id };
    }
    if (action === "pause") {
      job.status = "paused";
      return { job };
    }
    if (action === "resume" || action === "runNow") {
      if (job.chatMessage && !["active", "paused"].includes(job.status))
        throw new Error("Only a pending message can be sent before its scheduled time");
      if (job.runId || job.uncertain)
        throw new Error(
          "Review the previous run before resuming; create a new task if its outcome is unknown",
        );
      job.status = "active";
      delete job.error;
      job.nextAt =
        action === "runNow" ? Date.now() : Math.max(job.nextAt, Date.now());
      return { job };
    }
    throw new Error("Unknown schedule action");
  });
}
