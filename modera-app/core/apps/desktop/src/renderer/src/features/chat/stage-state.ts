import type { ConversationStageState } from "@modera/contracts";
import type { StreamState } from "./useRunStreams";

export function stageState(
  stream: StreamState,
  waiting: boolean,
  error: string,
  theme: "light" | "dark",
): ConversationStageState {
  const tools = stream.runId
    ? stream.toolCalls
        .filter((call) => !stream.toolResults.has(call.id))
        .slice(0, 32)
        .map((call) => ({
          id: call.id.slice(0, 200),
          name: call.name.slice(0, 200),
          title: (call.title || call.name).slice(0, 200),
        }))
    : [];
  const phase = error
    ? "failed"
    : waiting || (stream.runId && stream.pause && stream.pause !== "running")
      ? "waiting"
      : !stream.runId
        ? (stream.outcome ?? "idle")
        : tools.length
          ? "tools"
          : stream.content
            ? "responding"
            : "thinking";
  return { phase, runId: stream.runId, tools, theme };
}
