import { subscribeRuns } from "./run-subscription";
import { useEffect, useState } from "react";
import type {
  RunId,
  RunMetrics,
  ToolCall,
  ChatMessage,
} from "@modera/contracts";

export interface StreamState {
  readonly outcome?: "completed" | "cancelled" | "failed";
  readonly savedMessages?: readonly ChatMessage[];
  readonly messagePhase?: "commentary" | "final_answer" | undefined;
  readonly compaction?: "running" | "completed";
  readonly pause?: "running" | "requested" | "paused";
  readonly toolResults: ReadonlyMap<string, ChatMessage>;
  readonly toolCalls: readonly ToolCall[];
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
  runId: null,
  content: "",
  thinking: "",
  error: "",
  startedAt: 0,
};

/** Keep streams keyed by session so switching chats cannot mix output. */
export function useRunStreams(onFinished: () => Promise<void>) {
  const [streams, setStreams] = useState<Record<string, StreamState>>({});
  useEffect(() => {
    let alive = true;

    const handleEvent = (event: import("@modera/contracts").RunEvent) => {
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
          case "model.message.phase":
            next = { ...current, messagePhase: event.phase };
            break;
          case "run.compaction":
            next = { ...current, compaction: event.state };
            break;
          case "run.pause":
            next = { ...current, pause: event.state };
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
          case "tool.finished":
            next = {
              ...current,
              toolResults: new Map(current.toolResults).set(
                event.message.toolCallId!,
                event.message,
              ),
            };
            break;
          case "run.step.saved":
            if (event.preserveDraft) {
              const savedIds = new Set(event.messages.flatMap(message => message.toolCalls?.map(call => call.id) ?? []));
              next = { ...current, savedMessages: [...(current.savedMessages ?? []), ...event.messages],
                toolCalls: current.toolCalls.filter(call => !savedIds.has(call.id)),
                toolResults: new Map([...current.toolResults].filter(([id]) => !savedIds.has(id))) };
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
              savedMessages: current.savedMessages ?? [],
            };
            break;
        }
        return { ...previous, [event.sessionId]: next };
      });
      if (
        event.type === "run.step.saved" ||
        event.type === "run.input.queued" || event.type === "run.queue.changed"
      ) {
        void onFinished();
      }
      if (
        event.type === "run.completed" ||
        event.type === "run.cancelled" ||
        event.type === "run.failed"
      ) {
        void onFinished().then(() =>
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
        );
      }
    };
    const off = subscribeRuns(
      window.modera.runs,
      (snapshots) => {
        if (!alive) return;
        setStreams((previous) => {
          const next = { ...previous };
          for (const snapshot of snapshots) {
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
                pause:
                  snapshot.status === "pause-requested"
                    ? "requested"
                    : snapshot.status === "paused"
                      ? "paused"
                      : "running",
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
      handleEvent,
    );
    return () => {
      alive = false;
      off();
    };
  }, [onFinished]);
  return streams;
}
