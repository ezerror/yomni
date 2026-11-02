import type { ChatMessage } from "@anypal/contracts";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { piMessages } from "@anypal/model-transport";

/** Inspect the real pi-ai serializer before transport; no hand-built protocol fixture. */
async function wire(
  messages: readonly ChatMessage[],
  protocol: "openai-chat" | "anthropic-messages",
) {
  const model: import("@earendil-works/pi-ai").Model<
    import("@earendil-works/pi-ai").Api
  > = {
    id: "fixture",
    name: "Fixture",
    provider: protocol === "openai-chat" ? "pal-api" : "anthropic",
    api:
      protocol === "openai-chat" ? "openai-completions" : "anthropic-messages",
    baseUrl: "https://fixture.test/v1",
    reasoning: false,
    input: ["text", "image"],
    contextWindow: 0,
    maxTokens: 8192,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    compat:
      protocol === "openai-chat"
        ? {
            supportsDeveloperRole: false,
            supportsStore: false,
            maxTokensField: "max_tokens",
          }
        : { forceAdaptiveThinking: true },
  };
  const api =
    protocol === "openai-chat"
      ? await import("@earendil-works/pi-ai/api/openai-completions")
      : await import("@earendil-works/pi-ai/api/anthropic-messages");
  let result: Record<string, unknown>[] | undefined;
  // Both API modules implement the same model-neutral stream contract.
  const stream =
    api.stream as import("@earendil-works/pi-ai").ProviderStreams["stream"];
  for await (const _ of stream(
    model,
    normalizeContext({
      messages: piMessages(
        messages as readonly import("@anypal/contracts/model-inference").ModelInferenceMessage[],
        model,
      ),
    }),
    {
      apiKey: "fixture",
      cacheRetention: "none",
      onPayload(payload) {
        result = (payload as { messages: Record<string, unknown>[] }).messages;
        throw new Error("Payload captured before transport");
      },
    },
  )) {
    /* drain the intentional pre-transport error */
  }
  if (!result) throw new Error("No provider payload was generated");
  return result;
}
export const openAiMessages = (messages: readonly ChatMessage[]) =>
  wire(messages, "openai-chat");
export const anthropicMessages = (messages: readonly ChatMessage[]) =>
  wire(messages, "anthropic-messages");
