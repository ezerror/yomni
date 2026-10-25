import { describe, expect, it } from "vitest";
import {
  completionEndpoint,
  mergeChatModels,
  modelsEndpoint,
  MODEL_PROVIDER_PRESETS,
} from "@anypal/model-catalog";

describe("model catalog", () => {
  it("contains broad provider presets without duplicating execution logic", () => {
    expect(MODEL_PROVIDER_PRESETS.length).toBeGreaterThanOrEqual(20);
    expect(MODEL_PROVIDER_PRESETS.some((item) => item.id === "deepseek")).toBe(
      true,
    );
    expect(
      MODEL_PROVIDER_PRESETS.some(
        (item) => item.protocol === "anthropic-messages",
      ),
    ).toBe(true);
  });

  it("normalizes completion and model endpoints", () => {
    expect(completionEndpoint("https://api.example/v1", "openai-chat")).toBe(
      "https://api.example/v1/chat/completions",
    );
    expect(
      completionEndpoint("https://api.anthropic.com", "anthropic-messages"),
    ).toBe("https://api.anthropic.com/v1/messages");
    expect(
      modelsEndpoint("https://api.example/v1/chat/completions", "openai-chat"),
    ).toBe("https://api.example/v1/models");
  });

  it("merges fetched models while filtering non-chat models", () => {
    expect(
      mergeChatModels(["chat-a"], ["chat-a", "text-embedding-3", "chat-b"]),
    ).toEqual(["chat-a", "chat-b"]);
  });
});
