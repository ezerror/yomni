import type {
  ChatMessage,
  ConversationStagePresentation,
} from "@yomni/contracts";
import type { StreamState } from "./useRunStreams";
import { indexToolResults } from "./toolPresentation";
import { processToolState } from "./process-tool-state";
import { groupTurns, projectConversationProcess } from "./processProjection";
import { stageState } from "./stage-state";

/** Deliberately project display text only, never tool inputs, credentials or executable actions. */
export function stagePresentation(input: {
  contextId: string;
  locale: string;
  placement: "immersive" | "sidebar";
  composerHeight: number;
  messages: readonly ChatMessage[];
  live?: ChatMessage | undefined;
  stream: StreamState;
  waiting: boolean;
  error: string;
  theme: "light" | "dark";
}): ConversationStagePresentation {
  const { stream, messages } = input;
  const activity: ConversationStagePresentation["activity"][number][] = [];
  const results: ConversationStagePresentation["results"][number][] = [];
  const zh = input.locale.startsWith("zh");
  const add = (
    id: string,
    kind: (typeof activity)[number]["kind"],
    text: string,
  ) => {
    if (text.trim()) activity.push({ id, kind, text: text.slice(-12000) });
  };
  const labels = zh
    ? {
        done: "已完成",
        interrupted: "已中断",
        failed: "失败",
        running: "正在执行",
      }
    : {
        done: "Done",
        interrupted: "Interrupted",
        failed: "Failed",
        running: "Running",
      };
  const turns = groupTurns(messages.slice(-120));
  if (!turns.length) turns.push({ id: "live", steps: [] });
  let completionId: string | null = null;
  for (const turn of turns) {
    const current = turn === turns.at(-1);
    const running = current && !!stream.runId;
    const pending = current
      ? (stream.activityMessages ?? []).filter(
          (message) => !turn.steps.some((step) => step.id === message.id),
        )
      : [];
    const { items, final } = projectConversationProcess(
      turn.steps,
      running,
      current ? input.live : undefined,
      pending,
    );
    const outputs = indexToolResults(turn.steps);
    if (current)
      for (const [id, result] of stream.toolResults) outputs.set(id, result);
    if (turn.user) add(turn.user.id, "user", turn.user.content);
    for (const item of items) {
      if (item.kind === "message") {
        const { id, thinking, content } = item.message;
        if (thinking) add(id + ":thinking", "thinking", thinking);
        if (content) add(id, "progress", content);
        continue;
      }
      for (const call of item.calls) {
        const status = processToolState(call, outputs.get(call.id), running);
        add(
          call.id,
          "tool",
          labels[status] + " · " + (call.title || call.name),
        );
      }
    }
    if (final?.content.trim()) {
      results.push({ id: final.id, text: final.content });
      if (current && stream.outcome === "completed") completionId = final.id;
    }
  }
  if (input.error) add("error", "error", input.error);
  return {
    contextId: input.contextId,
    locale: input.locale,
    placement: input.placement,
    composerHeight: input.composerHeight,
    visible: !document.hidden,
    state: stageState(stream, input.waiting, input.error, input.theme),
    activity: activity.slice(-80),
    results: results.slice(-30),
    completionId,
  };
}
