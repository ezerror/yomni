import type {
  ChatMessage,
  ConversationStagePresentation,
} from "@anypal/contracts";
import type { StreamState } from "./useRunStreams";
import { stageState } from "./stage-state";

/** Deliberately project display text only, never tool inputs, credentials or executable actions. */
export function stagePresentation(input: {
  contextId: string;
  locale: string;
  placement: "immersive" | "sidebar";
  composerHeight: number;
  messages: readonly ChatMessage[];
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
  const finished = new Set(
    messages.filter((m) => m.role === "tool").map((m) => m.toolCallId),
  );
  for (const message of messages.slice(-120)) {
    if (message.role === "user") add(message.id, "user", message.content);
    if (message.role !== "assistant") continue;
    if (message.thinking)
      add(`${message.id}:thinking`, "thinking", message.thinking);
    for (const call of message.toolCalls ?? [])
      add(
        call.id,
        "tool",
        `${finished.has(call.id) ? (zh ? "已完成" : "Done") : zh ? "调用" : "Called"} · ${call.title || call.name}`,
      );
    if (message.phase === "commentary")
      add(message.id, "progress", message.content);
    else if (!message.toolCalls?.length && message.content.trim())
      results.push({ id: message.id, text: message.content });
  }
  if (stream.thinking) add("live:thinking", "thinking", stream.thinking);
  if (stream.messagePhase === "commentary")
    add("live:progress", "progress", stream.content);
  for (const call of stream.toolCalls)
    add(
      `live:${call.id}`,
      "tool",
      `${stream.toolResults.has(call.id) ? (zh ? "已完成" : "Done") : zh ? "正在执行" : "Running"} · ${call.title || call.name}`,
    );
  if (input.error) add("error", "error", input.error);
  const lastUser = messages.map((m) => m.role).lastIndexOf("user");
  const final = messages
    .slice(lastUser + 1)
    .reverse()
    .find(
      (m) =>
        m.role === "assistant" &&
        m.phase !== "commentary" &&
        !m.toolCalls?.length &&
        m.content.trim(),
    );
  return {
    contextId: input.contextId,
    locale: input.locale,
    placement: input.placement,
    composerHeight: input.composerHeight,
    visible: !document.hidden,
    state: stageState(stream, input.waiting, input.error, input.theme),
    activity: activity.slice(-80),
    results: results.slice(-30),
    completionId: stream.outcome === "completed" && final ? final.id : null,
  };
}
