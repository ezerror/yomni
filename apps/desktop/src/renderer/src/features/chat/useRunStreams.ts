import { bufferRunEvents } from "./run-event-buffer";
import { subscribeRuns } from "./run-subscription";
import { runApi } from "../../app/run-api";
import { useEffect, useState } from "react";
import type { RunId, RunMetrics, ToolCall, ChatMessage } from "@anypal/contracts";

export interface StreamState {
  readonly awaitingChildren?: boolean;
  readonly outcome?: "completed" | "cancelled" | "failed";
  readonly savedMessages?: readonly ChatMessage[];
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

/** Keep streams keyed by session so switching chats cannot mix output. */
export function useRunStreams(
  onFinished: () => Promise<void>,
  sessionId?: string,
) {
  const [streams, setStreams] = useState<Record<string, StreamState>>({});
  useEffect(() => {
    let alive = true;

    const applyEvent = (event: import("@anypal/contracts").RunEvent) => {
      if (sessionId && event.sessionId !== sessionId) return;
      if (event.type === "run.started")
        void window.pal.runs
          .timing({
            phase: "renderer.run.event",
            traceId: crypto.randomUUID(),
            sessionId: event.sessionId,
          })
          .catch(() => {});
      setStreams((previous) => {
        const current = previous[event.sessionId] ?? emptyStream;
        if (
          event.type !== "run.started" &&
          current.runId &&
          current.runId !== event.runId
        )
          return previous;
        let next = current;
        switch (event.type) {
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
                ...current.toolCalls.filter(
                  (call) => call.id !== event.call.id,
                ),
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
                ...current.toolCalls.filter(
                  (item) => item.id !== event.toolCallId,
                ),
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
              const savedIds = new Set(
                event.messages.flatMap(
                  (message) => message.toolCalls?.map((call) => call.id) ?? [],
                ),
              );
              next = {
                ...current,
                savedMessages: [
                  ...(current.savedMessages ?? []),
                  ...event.messages,
                ],
                toolCalls: current.toolCalls.filter(
                  (call) => !savedIds.has(call.id),
                ),
                toolResults: new Map(
                  [...current.toolResults].filter(([id]) => !savedIds.has(id)),
                ),
              };
              break;
            }
            next = {
              ...current,
              savedMessages: [
                ...(current.savedMessages ?? []),
                ...event.messages,
              ],
              messagePhase: undefined,
              content: "",
              thinking: "",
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
              outcome:
                event.type === "run.completed" ? "completed" : "cancelled",
              ...(current.metrics ? { metrics: current.metrics } : {}),
              savedMessages: current.savedMessages ?? [],
            };
            break;
        }
        return next === current
          ? previous
          : { ...previous, [event.sessionId]: next };
      });
      if (
        event.type === "run.input.queued" ||
        event.type === "run.queue.changed"
      ) {
        void onFinished();
      }
      if (
        event.type === "run.completed" ||
        event.type === "run.cancelled" ||
        event.type === "run.failed"
      ) {
        void onFinished()
          .then(() =>
            setStreams((previous) => {
              const current = previous[event.sessionId];
              if (!current || current.runId) return previous;
              return {
                ...previous,
                [event.sessionId]: {
                  ...emptyStream,
                  ...(current.outcome ? { outcome: current.outcome } : {}),
                  error: current.error,
                },
              };
            }),
          )
          .catch(() => {
            /* Retain committed stream evidence when history refresh fails. */
          });
      }
    };
    const buffer = bufferRunEvents(applyEvent);
    const off = subscribeRuns(
      runApi,
      (snapshots) => {
        if (!alive) return;
        // A scoped panel can mount mid-run. Refresh durable history after the
        // snapshot boundary so steps committed between its initial read and this
        // snapshot are not lost when subscribeRuns discards older deltas.
        if (sessionId) void onFinished().catch(() => {});
        setStreams((previous) => {
          const next = { ...previous };
          for (const snapshot of snapshots) {
            if (sessionId && snapshot.sessionId !== sessionId) continue;
            const active = [
              "starting",
              "running",
              "pause-requested",
              "paused",
            ].includes(snapshot.status);
            if (active) {
              next[snapshot.sessionId] = {
                ...emptyStream,
                runId: snapshot.runId,
                awaitingChildren: snapshot.awaitingChildren ?? false,
                toolCalls: snapshot.toolCalls ?? [],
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
                ...(snapshot.compaction
                  ? { compaction: snapshot.compaction }
                  : {}),
              };
            } else if (snapshot.status === "interrupted") {
              next[snapshot.sessionId] = {
                ...emptyStream,
                error: snapshot.error ?? "Task interrupted",
              };
            }
          }
          return next;
        });
      },
      buffer.push,
    );
    return () => {
      alive = false;
      buffer.dispose();
      off();
    };
  }, [onFinished, sessionId]);
  return streams;
}
