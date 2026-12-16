import { createHash } from "node:crypto";
import type { ChatMessage } from "@yomni/contracts";
import { viewedImage } from "../protocols/tool-events";

export const emptyUsage = () => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
});
export function fromNative(value: any): ChatMessage {
  const content =
    typeof value.content === "string"
      ? [{ type: "text", text: value.content }]
      : (value.content ?? []);
  const calls =
    value.yomniCalls ??
    content
      .filter((part: any) => part.type === "toolCall")
      .map((part: any) => {
        const cliActivity = part.name === "read" ? viewedImage(part.arguments?.path) : undefined;
        return { id: part.id, name: part.name, input: part.arguments, ...(cliActivity ? { cliActivity } : {}) };
      });
  const images = content
    .filter((part: any) => part.type === "image")
    .map((part: any) => ({ data: part.data, mimeType: part.mimeType }));
  const text = content
    .filter((part: any) => part.type === "text")
    .map((part: any) => part.text)
    .join("\n");
  const thinking = content
    .filter((part: any) => part.type === "thinking")
    .map((part: any) => part.thinking)
    .join("\n");
  return {
    id:
      value.yomniId ??
      createHash("sha256")
        .update(JSON.stringify(value))
        .digest("hex")
        .slice(0, 32),
    role: value.role === "toolResult" ? "tool" : value.role,
    content: text,
    createdAt: new Date(
      Number.isFinite(value.timestamp) ? value.timestamp : 0,
    ).toISOString(),
    ...(thinking ? { thinking } : {}),
    ...(calls.length ? { toolCalls: calls } : {}),
    ...(images.length ? { images } : {}),
    ...(value.toolCallId ? { toolCallId: value.toolCallId } : {}),
    ...(value.role === "toolResult"
      ? {
          outcome:
            value.yomniOutcome ?? (value.isError ? "failed" : "completed"),
        }
      : {}),
    ...(value.yomniBlocks ? { modelBlocks: value.yomniBlocks } : {}),
    ...(value.yomniPhase ? { phase: value.yomniPhase } : {}),
    ...(value.yomniReasoning ? { reasoning: value.yomniReasoning } : {}),
  };
}
export function toNative(value: ChatMessage, toolName = "tool"): any {
  const timestamp = Date.parse(value.createdAt) || 0;
  const content: any[] = [
    ...(value.thinking ? [{ type: "thinking", thinking: value.thinking }] : []),
    ...(value.content ? [{ type: "text", text: value.content }] : []),
    ...(value.images ?? []).map((image) => ({ type: "image", ...image })),
    ...(value.toolCalls ?? []).map((call) => ({
      type: "toolCall",
      id: call.id,
      name: call.name,
      arguments: call.input,
    })),
  ];
  const extra = {
    yomniId: value.id,
    ...(value.modelBlocks ? { yomniBlocks: value.modelBlocks } : {}),
    ...(value.phase ? { yomniPhase: value.phase } : {}),
  };
  if (value.role === "system")
    return { role: "system", content: value.content, timestamp, ...extra };
  if (value.role === "tool")
    return {
      role: "toolResult",
      toolCallId: value.toolCallId,
      toolName,
      content,
      ...(value.toolFileChange && "patch" in value.toolFileChange
        ? { details: { patch: value.toolFileChange.patch } }
        : {}),
      isError: value.outcome === "failed" || value.outcome === "cancelled",
      ...(value.outcome ? { yomniOutcome: value.outcome } : {}),
      timestamp,
      ...extra,
    };
  if (value.role === "assistant")
    return {
      role: "assistant",
      content,
      api: "yomni",
      provider: "yomni",
      model: "selected",
      usage: emptyUsage(),
      stopReason: value.toolCalls?.length ? "toolUse" : "stop",
      timestamp,
      ...extra,
    };
  return { role: "user", content, timestamp, ...extra };
}
/** Durable comparison excludes presentation IDs and usage, while retaining model-native evidence. */
export function historyKey(messages: readonly ChatMessage[]): string {
  return createHash("sha256")
    .update(
      JSON.stringify(
        messages.map((m) => [
          m.role,
          m.content,
          m.thinking ?? "",
          m.toolCalls ?? [],
          m.toolCallId ?? "",
          m.images ?? [],
          m.modelBlocks ?? [],
          m.attachments?.map(({ id, name, mimeType }) => [
            id,
            name,
            mimeType,
          ]) ?? [],
          m.role === "tool" ? (m.outcome ?? "completed") : "",
        ]),
      ),
    )
    .digest("hex");
}
