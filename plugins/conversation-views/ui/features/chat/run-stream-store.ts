import type { ConversationWorkflowRun as RunSnapshot } from "@yomni/contracts/conversation-workflow";
import type {
  ChatMessage,
  RunEvent,
  RunId,
  RunMetrics,
  ToolCall,
} from "@yomni/contracts";
import { bufferRunEvents } from "./run-event-buffer";
import { subscribeRuns } from "./run-subscription";

export interface StreamState {
  readonly awaitingChildren?: boolean;
  readonly outcome?: "completed" | "cancelled" | "failed";
  readonly savedMessages?: readonly ChatMessage[];
  readonly activityMessages?: readonly ChatMessage[];
  readonly messagePhase?: "commentary" | "final_answer" | undefined;
  readonly compaction?: "running" | "completed";
  readonly toolResults: ReadonlyMap<string, ChatMessage>;
  readonly toolCalls: readonly ToolCall[];
  readonly toolProgress: ReadonlyMap<string, string>;
  readonly runId: RunId | null;
  readonly content: string;
  readonly thinking: string;
  readonly error: string;
  readonly startedAt: number;
  readonly metrics?: RunMetrics;
}
export const emptyStream: StreamState = {
  toolResults: new Map(),
  toolCalls: [],
  toolProgress: new Map(),
  runId: null,
  content: "",
  thinking: "",
  error: "",
  startedAt: 0,
};

const liveOutputWindow = 512 * 1024;
function appendLiveOutput(previous: string, delta: string): string {
  const next = previous + delta;
  return next.length <= liveOutputWindow
    ? next
    : next.slice(-liveOutputWindow).replace(/^[\uDC00-\uDFFF]/, "");
}

/** Project every accepted event in order; rendering subscribes separately. */
export function reduceRunStream(
  current: StreamState,
  event: RunEvent,
): StreamState {
  if (
    event.type !== "run.started" &&
    current.runId &&
    current.runId !== event.runId
  )
    return current;
  let next = current;
  switch (event.type) {
    case "model.activity":
      next = {
        ...current,
        activityMessages: [
          ...(current.activityMessages ?? []).filter((item) => item.id !== event.message.id),
          event.message,
        ],
      };
      break;
    case "tool.output.delta":
      next = {
        ...current,
        toolCalls: current.toolCalls.map((call) =>
          call.id === event.toolCallId
            ? { ...call, outputPreview: appendLiveOutput(call.outputPreview ?? "", event.delta) }
            : call,
        ),
      };
      break;
    case "run.delegation.wait":
      next = { ...current, awaitingChildren: event.waiting };
      break;
    case "model.message.phase":
      next = { ...current, messagePhase: event.phase };
      break;
    case "run.compaction":
      next = { ...current, compaction: event.state };
      break;
    case "tool.started":
      next = {
        ...current,
        toolCalls: [
          ...current.toolCalls.filter((call) => call.id !== event.call.id),
          event.call,
        ],
      };
      break;
    case "tool.input.delta": {
      if (event.reset) {
        next = {
          ...current,
          toolCalls: current.toolCalls.filter(
            (call) => call.id !== event.toolCallId,
          ),
        };
        break;
      }
      const previousCall = current.toolCalls.find(
        (call) => call.id === event.toolCallId,
      );
      const previousInput = previousCall?.input as
        | {
            __streamingPreview?: {
              path?: string;
              text?: string;
              added?: number;
              removed?: number;
            };
          }
        | undefined;
      const preview = event.preview ?? previousInput?.__streamingPreview;
      const call: ToolCall = {
        id: event.toolCallId,
        name: event.name,
        title: event.name,
        input: { __streamingPreview: preview ?? {} },
      };
      next = {
        ...current,
        toolCalls: [
          ...current.toolCalls.filter((item) => item.id !== event.toolCallId),
          call,
        ],
      };
      break;
    }
    case "tool.finished":
      next = {
        ...current,
        toolProgress: new Map(
          [...current.toolProgress].filter(
            ([id]) => id !== event.message.toolCallId,
          ),
        ),
        toolResults: new Map(current.toolResults).set(
          event.message.toolCallId!,
          event.message,
        ),
      };
      break;
    case "tool.progress":
      next = {
        ...current,
        toolProgress: new Map(current.toolProgress).set(
          event.toolCallId,
          event.message,
        ),
      };
      break;
    case "run.step.saved":
      if (event.preserveDraft) {
        const savedMessages = new Set(event.messages.map((message) => message.id));
        const savedIds = new Set(
          event.messages.flatMap(
            (message) => message.toolCalls?.map((call) => call.id) ?? [],
          ),
        );
        next = {
          ...current,
          savedMessages: [...(current.savedMessages ?? []), ...event.messages],
          activityMessages: (current.activityMessages ?? []).filter((item) => !savedMessages.has(item.id)),
          toolCalls: current.toolCalls.filter((call) => !savedIds.has(call.id)),
          toolResults: new Map(
            [...current.toolResults].filter(([id]) => !savedIds.has(id)),
          ),
        };
        break;
      }
      next = {
        ...current,
        savedMessages: [...(current.savedMessages ?? []), ...event.messages],
        messagePhase: undefined,
        content: "",
        thinking: "",
        activityMessages: [],
        toolCalls: [],
        toolResults: new Map(),
        toolProgress: new Map(),
      };
      break;
    case "run.started":
      next = {
        ...emptyStream,
        runId: event.runId,
        startedAt: Date.now(),
      };
      break;
    case "model.text.delta":
      next = { ...current, content: current.content + event.delta };
      break;
    case "model.thinking.delta":
      next = { ...current, thinking: current.thinking + event.delta };
      break;
    case "run.metrics":
      next = { ...current, metrics: event.metrics };
      break;
    case "run.failed":
      // Clear live deltas, but retain committed steps until history refreshes.
      next = {
        ...emptyStream,
        outcome: "failed",
        ...(current.metrics ? { metrics: current.metrics } : {}),
        savedMessages: current.savedMessages ?? [],
        error: event.message,
      };
      break;
    case "run.completed":
    case "run.cancelled":
      next = {
        ...emptyStream,
        outcome: event.type === "run.completed" ? "completed" : "cancelled",
        ...(current.metrics ? { metrics: current.metrics } : {}),
        savedMessages: current.savedMessages ?? [],
      };
      break;
  }
  return next;
}

type Listener = () => void;

/** Body updates notify only their session; chrome subscribes to active IDs. */
export class RunStreamStore {
  private readonly values = new Map<string, StreamState>();
  private readonly cursors = new Map<
    string,
    { runId: RunId; sequence: number }
  >();
  private all: Record<string, StreamState> | undefined;
  private running: ReadonlySet<string> = new Set();
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly allListeners = new Set<Listener>();
  private readonly runningListeners = new Set<Listener>();
  private changed = new Set<string>();
  private runningChanged = false;
  private scheduled = false;

  getSession = (sessionId: string): StreamState =>
    this.values.get(sessionId) ?? emptyStream;

  getAll = (): Record<string, StreamState> =>
    (this.all ??= Object.fromEntries(this.values));

  getRunning = (): ReadonlySet<string> => this.running;

  subscribe = (sessionId: string, listener: Listener): (() => void) => {
    let listeners = this.listeners.get(sessionId);
    if (!listeners) this.listeners.set(sessionId, (listeners = new Set()));
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (!listeners.size && this.listeners.get(sessionId) === listeners)
        this.listeners.delete(sessionId);
    };
  };

  subscribeAll = (listener: Listener): (() => void) => {
    this.allListeners.add(listener);
    return () => this.allListeners.delete(listener);
  };

  subscribeRunning = (listener: Listener): (() => void) => {
    this.runningListeners.add(listener);
    return () => this.runningListeners.delete(listener);
  };

  private replace(sessionId: string, next: StreamState): void {
    const previous = this.getSession(sessionId);
    if (previous === next) return;
    this.values.set(sessionId, next);
    this.all = undefined;
    this.changed.add(sessionId);
    if (!!previous.runId !== !!next.runId) {
      const running = new Set(this.running);
      if (next.runId) running.add(sessionId);
      else running.delete(sessionId);
      this.running = running;
      this.runningChanged = true;
    }
    if (this.scheduled) return;
    this.scheduled = true;
    // A buffer flush can contain many sessions or alternating content/thinking.
    // Apply every event synchronously, then publish one notification per session.
    queueMicrotask(() => {
      this.scheduled = false;
      const changed = this.changed;
      const runningChanged = this.runningChanged;
      this.changed = new Set();
      this.runningChanged = false;
      for (const session of changed)
        for (const listener of [...(this.listeners.get(session) ?? [])])
          listener();
      for (const listener of [...this.allListeners]) listener();
      if (runningChanged)
        for (const listener of [...this.runningListeners]) listener();
    });
  }

  accept(event: RunEvent): boolean {
    const current = this.getSession(event.sessionId);
    if (
      event.type !== "run.started" &&
      current.runId &&
      current.runId !== event.runId
    )
      return false;
    if (this.covers(event)) return false;
    if (event.eventSequence !== undefined) {
      const previous = this.cursors.get(event.sessionId);
      this.cursors.set(event.sessionId, {
        runId: event.runId,
        sequence:
          previous?.runId === event.runId
            ? Math.max(previous.sequence, event.eventSequence)
            : event.eventSequence,
      });
    } else if (event.type === "run.started")
      this.cursors.delete(event.sessionId);
    this.replace(event.sessionId, reduceRunStream(current, event));
    return true;
  }

  covers(event: RunEvent): boolean {
    const cursor = this.cursors.get(event.sessionId);
    return (
      event.eventSequence !== undefined &&
      cursor?.runId === event.runId &&
      event.eventSequence <= cursor.sequence
    );
  }

  restore(snapshots: readonly RunSnapshot[], sessionId?: string): void {
    for (const snapshot of snapshots) {
      if (sessionId && snapshot.sessionId !== sessionId) continue;
      const cursor = this.cursors.get(snapshot.sessionId);
      if (snapshot.eventSequence !== undefined) {
        if (
          cursor?.runId === snapshot.runId &&
          snapshot.eventSequence < cursor.sequence
        )
          continue;
      }
      const active = [
        "starting",
        "running",
        "pause-requested",
        "paused",
      ].includes(snapshot.status);
      if (active) {
        if (snapshot.eventSequence !== undefined)
          this.cursors.set(snapshot.sessionId, {
            runId: snapshot.runId,
            sequence: snapshot.eventSequence,
          });
        this.replace(snapshot.sessionId, {
          ...emptyStream,
          runId: snapshot.runId,
          awaitingChildren: snapshot.awaitingChildren ?? false,
          toolCalls: snapshot.toolCalls ?? [],
          ...(snapshot.activityMessages ? { activityMessages: snapshot.activityMessages } : {}),
          toolResults: new Map(
            (snapshot.toolResults ?? []).map((item) => [
              item.toolCallId!,
              item,
            ]),
          ),
          content: snapshot.content ?? "",
          thinking: snapshot.thinking ?? "",
          startedAt: Date.parse(snapshot.startedAt),
          ...(snapshot.metrics ? { metrics: snapshot.metrics } : {}),
          ...(snapshot.messagePhase
            ? { messagePhase: snapshot.messagePhase }
            : {}),
          ...(snapshot.compaction ? { compaction: snapshot.compaction } : {}),
        });
      } else if (
        snapshot.status === "completed" ||
        snapshot.status === "cancelled" ||
        snapshot.status === "failed"
      ) {
        const current = this.getSession(snapshot.sessionId);
        // A reconnect may cover a terminal event with the snapshot cursor.
        // Settle that same live run even when its final event was never seen,
        // without letting an older run's snapshot clear a newer active run.
        if (current.runId && current.runId !== snapshot.runId) continue;
        if (snapshot.eventSequence !== undefined)
          this.cursors.set(snapshot.sessionId, {
            runId: snapshot.runId,
            sequence: snapshot.eventSequence,
          });
        const metrics = snapshot.metrics ?? current.metrics;
        this.replace(snapshot.sessionId, {
          ...emptyStream,
          outcome: snapshot.status,
          savedMessages: current.savedMessages ?? [],
          ...(metrics ? { metrics } : {}),
          error:
            snapshot.status === "failed"
              ? (snapshot.error ?? current.error)
              : "",
        });
      } else if (snapshot.status === "interrupted") {
        this.replace(snapshot.sessionId, {
          ...emptyStream,
          error: snapshot.error ?? "Task interrupted",
        });
      }
    }
  }

  historyRefreshed(sessionId: string, expected: StreamState): void {
    // An older refresh may finish after a new run has already completed too.
    // Identity, rather than runId=null, proves which terminal view it replaces.
    if (this.getSession(sessionId) !== expected || expected.runId) return;
    this.replace(sessionId, {
      ...emptyStream,
      ...(expected.outcome ? { outcome: expected.outcome } : {}),
      error: expected.error,
    });
  }
}

export function connectRunStreams(
  store: RunStreamStore,
  api: Parameters<typeof subscribeRuns>[0],
  onFinished: () => Promise<void>,
  sessionId?: string,
  onStarted?: (sessionId: string) => void,
): () => void {
  let alive = true;
  const refresh = (
    terminals: readonly (readonly [string, StreamState])[] = [],
  ) => {
    void onFinished()
      .then(() => {
        if (alive)
          for (const [id, terminal] of terminals)
            store.historyRefreshed(id, terminal);
      })
      .catch(() => {
        /* Preserve committed evidence until durable history can be read. */
      });
  };
  const apply = (event: RunEvent) => {
    if (sessionId && event.sessionId !== sessionId) return;
    if (!store.accept(event)) return;
    if (event.type === "run.started") onStarted?.(event.sessionId);
    if (event.type === "run.input.queued" || event.type === "run.queue.changed")
      void onFinished().catch(() => {});
    if (
      event.type === "run.completed" ||
      event.type === "run.cancelled" ||
      event.type === "run.failed"
    ) {
      refresh([[event.sessionId, store.getSession(event.sessionId)]]);
    }
  };
  const buffer = bufferRunEvents(apply);
  const off = subscribeRuns(
    api,
    (snapshots) => {
      if (!alive) return;
      const settled = snapshots.filter(
        (snapshot) =>
          (!sessionId || snapshot.sessionId === sessionId) &&
          ["completed", "cancelled", "failed"].includes(snapshot.status) &&
          store.getSession(snapshot.sessionId).runId === snapshot.runId,
      );
      store.restore(snapshots, sessionId);
      // Scoped panels and reconnects can bridge the terminal event itself.
      if (sessionId || settled.length)
        refresh(
          settled.map(
            (snapshot) =>
              [
                snapshot.sessionId,
                store.getSession(snapshot.sessionId),
              ] as const,
          ),
        );
    },
    (event) => {
      // Discard replay before coalescing: a later text batch must not include
      // earlier deltas already held by the same live store.
      if (!store.covers(event)) buffer.push(event);
    },
  );
  return () => {
    alive = false;
    buffer.dispose();
    off();
  };
}
