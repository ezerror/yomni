import { transportRequest } from "./fixtures/transport-request";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelProfile, ReasoningEffort } from "@anypal/contracts";
import { createApiModelAdapter } from "../src/pi-api-adapter";
import {
  anthropicStart,
  anthropicDone,
  anthropicStream,
} from "./fixtures/model-streams";
afterEach(() => vi.unstubAllGlobals());
const profile: ModelProfile = {
  id: "service",
  name: "DeepSeek",
  providerId: "deepseek",
  models: ["pro"],
  defaultModel: "pro",
  baseUrl: "https://api.deepseek.com",
  protocol: "openai-chat",
  enabled: true,
  hasApiKey: false,
  updatedAt: "",
};
const document = {
  deepseek: {
    name: "DeepSeek",
    models: {
      pro: {
        name: "Pro",
        capabilities: {
          reasoning: {
            supported: true,
            toggle: true,
            effort: ["low", "high", "max"],
            default: { type: "effort", value: "high" },
          },
          tools: { supported: true },
        },
        modalities: {
          input: [
            "text",
            "image/png",
            "image/jpeg",
            "audio/wav",
            "application/pdf",
          ],
          output: ["text"],
        },
        api: { "chat-completions": { base_url: "https://api.deepseek.com" } },
        limit: { context: 1048576, output: 393216 },
      },
    },
  },
};
afterEach(() => vi.unstubAllGlobals());

const request = {
  ...transportRequest(),
  messages: [],
  tools: [],
  signal: new AbortController().signal,
};
describe("reasoning wire parameters", () => {
  it.each(["none", "max", "default"] as const)(
    "sends DeepSeek %s without substituting another level",
    async (reasoningEffort) => {
      const fetch = vi
        .fn()
        .mockResolvedValue(
          new Response(
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
          ),
        );
      vi.stubGlobal("fetch", fetch);
      const adapter = await createApiModelAdapter({
        baseUrl: profile.baseUrl,
        apiKey: "",
        model: "pro",
        reasoningEffort,
        supportsReasoningToggle: true,
      });
      for await (const _ of adapter.stream(request)) {
        /* drain */
      }
      const body = JSON.parse(fetch.mock.calls[0]![1].body);
      expect(body.thinking?.type).toBe(
        reasoningEffort === "default"
          ? undefined
          : reasoningEffort === "none"
            ? "disabled"
            : "enabled",
      );
      expect(body.reasoning_effort).toBe(
        reasoningEffort === "max" ? "max" : undefined,
      );
    },
  );
  it.each(["none", "max", "default"] as const)(
    "sends Anthropic %s with the right toggle",
    async (reasoningEffort: ReasoningEffort) => {
      const fetch = vi
        .fn()
        .mockResolvedValue(
          new Response(anthropicStream([anthropicStart, ...anthropicDone])),
        );
      vi.stubGlobal("fetch", fetch);
      for await (const _ of (
        await createApiModelAdapter({
          protocol: "anthropic-messages",
          baseUrl: "https://api.anthropic.com",
          apiKey: "",
          model: "claude",
          reasoningEffort,
          supportsReasoningToggle: true,
        })
      ).stream(request)) {
        /* drain */
      }
      const body = JSON.parse(fetch.mock.calls[0]![1].body);
      expect(body.thinking?.type).toBe(
        reasoningEffort === "none"
          ? "disabled"
          : reasoningEffort === "default"
            ? undefined
            : "adaptive",
      );
      expect(body.output_config?.effort).toBe(
        reasoningEffort === "max" ? "max" : undefined,
      );
    },
  );
});
