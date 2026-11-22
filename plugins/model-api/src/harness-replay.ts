import { createHash } from "node:crypto";
import type {
  ModelInferenceMessage,
  ModelInferenceOutputEvent,
} from "@yomni/contracts/model-inference";

export function clientCallId(id: string): string {
  // pi-ai combines Responses call and item IDs. Client-facing IDs must remain legal.
  return /^[A-Za-z0-9_-]{1,64}$/.test(id)
    ? id
    : `call_${createHash("sha256").update(id).digest("hex").slice(0, 40)}`;
}

/** Same-lease replay for signed thinking and opaque tool IDs required by the upstream. */
export class HarnessReplay {
  private readonly rounds = new Map<string, Partial<ModelInferenceMessage>>();
  private key(content: string, calls: ModelInferenceMessage["toolCalls"]) {
    return JSON.stringify([
      content,
      calls?.map((call) => [clientCallId(call.id), call.name, call.input]),
    ]);
  }
  async *capture(events: AsyncIterable<ModelInferenceOutputEvent>) {
    let text = "",
      thinking = "";
    let blocks: ModelInferenceMessage["modelBlocks"];
    const calls: NonNullable<ModelInferenceMessage["toolCalls"]>[number][] = [];
    for await (const event of events) {
      if (event.type === "text-delta") text += event.text;
      if (event.type === "thinking-delta") thinking += event.text;
      if (event.type === "model-blocks") blocks = event.blocks;
      if (event.type === "tool-call")
        calls.push({ id: event.id, name: event.name, input: event.input });
      if (event.type === "completed" && calls.length) {
        this.rounds.set(this.key(text, calls), {
          toolCalls: calls,
          ...(blocks ? { modelBlocks: blocks } : {}),
          ...(thinking ? { thinking } : {}),
        });
      }
      yield event;
    }
  }
  restore(messages: readonly ModelInferenceMessage[]): ModelInferenceMessage[] {
    const ids = new Map<string, string>();
    return messages.map((message) => {
      if (message.role === "assistant" && message.toolCalls?.length) {
        const saved = this.rounds.get(
          this.key(message.content, message.toolCalls),
        );
        if (saved) {
          for (const call of saved.toolCalls ?? [])
            ids.set(clientCallId(call.id), call.id);
          return { ...message, ...saved };
        }
      }
      if (
        message.role === "tool" &&
        message.toolCallId &&
        ids.has(message.toolCallId)
      )
        return { ...message, toolCallId: ids.get(message.toolCallId)! };
      return message;
    });
  }
}
