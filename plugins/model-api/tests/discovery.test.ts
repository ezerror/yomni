import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MODEL_PROVIDER_PRESETS,
  mergeChatModels,
  modelSupportsPurpose,
  providerSupportsPurpose,
} from "@yomni/model-catalog";
import { discover } from "../src/configuration";

afterEach(() => vi.unstubAllGlobals());

describe("model discovery purposes", () => {
  it("excludes known non-chat families from ID-only lists without excluding vision chat", () => {
    expect(
      mergeChatModels([
        "gpt-4.1",
        "gpt-realtime-2.1-mini",
        "gpt-audio",
        "gpt-4o-mini-transcribe",
        "gpt-image-1",
        "gemini-2.5-flash-image",
        "black-forest-labs/FLUX.1-schnell",
        "dall-e-3",
        "sora-2",
        "text-embedding-3-small",
        "BAAI/bge-m3",
        "Qwen/Qwen3-Reranker-8B",
        "mistral-ocr-latest",
        "omni-moderation-latest",
        "Qwen/Qwen3-VL-8B-Instruct",
        "private-chat-v1",
        " private-chat-v1 ",
      ]),
    ).toEqual(["gpt-4.1", "Qwen/Qwen3-VL-8B-Instruct", "private-chat-v1"]);
  });

  it("uses explicit response capabilities before ID heuristics", () => {
    expect(
      modelSupportsPurpose("private-model", "chat", {
        capabilities: { chat_completion: false, embedding: true },
      }),
    ).toBe(false);
    expect(
      modelSupportsPurpose("private-model", "embedding", {
        capabilities: { embedding: { supported: true } },
      }),
    ).toBe(true);
    expect(
      modelSupportsPurpose("my-audio-assistant", "chat", {
        supported_endpoints: ["/v1/chat/completions"],
      }),
    ).toBe(true);
    expect(
      modelSupportsPurpose("private-model", "chat", {
        supported_endpoints: ["/v1/realtime"],
      }),
    ).toBe(false);
    expect(
      modelSupportsPurpose("private-model", "embedding", {
        type: "embedding",
      }),
    ).toBe(true);
  });

  it("uses output metadata and catalog facts without confusing image input with image output", () => {
    expect(
      modelSupportsPurpose("private-model", "chat", {
        architecture: {
          input_modalities: ["image", "text"],
          output_modalities: ["text"],
        },
      }),
    ).toBe(true);
    expect(
      modelSupportsPurpose("private-model", "chat", {
        architecture: { output_modalities: ["text", "image"] },
      }),
    ).toBe(false);
    expect(
      modelSupportsPurpose("gpt-4o-transcribe", "chat", {
        architecture: { output_modalities: ["text"] },
      }),
    ).toBe(false);
    expect(
      modelSupportsPurpose("private-model", "embedding", {
        architecture: { output_modalities: ["embeddings"] },
      }),
    ).toBe(true);
    expect(
      modelSupportsPurpose("private-model", "chat", undefined, {
        output: ["audio"],
      }),
    ).toBe(false);
    expect(
      modelSupportsPurpose("private-model", "embedding", undefined, {
        output: ["embedding"],
      }),
    ).toBe(true);
  });

  it("keeps unknown chat IDs discoverable but does not infer vector support", () => {
    expect(modelSupportsPurpose("company/production", "chat")).toBe(true);
    expect(modelSupportsPurpose("company/production", "embedding")).toBe(false);
    expect(modelSupportsPurpose("BAAI/bge-m3", "embedding")).toBe(true);
    expect(modelSupportsPurpose("mistral-embed", "embedding")).toBe(true);
    expect(modelSupportsPurpose("BAAI/bge-reranker-v2-m3", "embedding")).toBe(
      false,
    );
  });

  it("filters mixed API results while preserving explicit seed choices", async () => {
    const data = [
      { id: "gpt-4.1" },
      { id: "gpt-realtime-2.1-mini" },
      { id: "vector-private", type: "embedding" },
      { id: "chat-private", capabilities: { chat_completion: true } },
      { id: "image-private", architecture: { output_modalities: ["image"] } },
      { id: "text-embedding-3-small" },
      { id: "rerank-private", type: "rerank" },
      null,
      { id: 123 },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ data }))),
    );
    const endpoint = {
      discover: (
        input: Omit<
          import("@yomni/contracts/model-profiles").DiscoverModelsInput,
          "seedModels"
        >,
        seedModels: readonly string[],
      ) =>
        discover(
          {
            pluginId: "yomni.model-api",
            services: {},
            signal: new AbortController().signal,
          } as never,
          { ...input, seedModels },
          {
            signal: new AbortController().signal,
            callerAuthority: {
              signal: new AbortController().signal,
              available: () => true,
              grantedPermissions: ["yomni.models.write"],
            },
          } as never,
        ),
    };
    const connection = {
      protocol: "openai-chat" as const,
      baseUrl: "https://example.test/v1",
      apiKey: "",
    };
    expect(
      await endpoint.discover(connection, ["manually-configured"]),
    ).toEqual(["manually-configured", "gpt-4.1", "chat-private"]);
    expect(
      await endpoint.discover({ ...connection, purpose: "embedding" }, [
        "private-vector",
      ]),
    ).toEqual(["private-vector", "vector-private", "text-embedding-3-small"]);
  });

  it("requires an explicit embedding preset capability, not just an OpenAI chat protocol", () => {
    const vectorProviders = MODEL_PROVIDER_PRESETS.filter((preset) =>
      providerSupportsPurpose(preset, "embedding"),
    ).map((preset) => preset.id);
    expect(vectorProviders).toEqual(
      expect.arrayContaining([
        "openai",
        "google",
        "mistral",
        "ollama",
        "custom",
      ]),
    );
    expect(vectorProviders).not.toEqual(expect.arrayContaining(["deepseek"]));
    expect(
      providerSupportsPurpose(
        { id: "new", name: "New", protocol: "openai-chat", baseUrl: "" },
        "embedding",
      ),
    ).toBe(false);
    expect(
      MODEL_PROVIDER_PRESETS.every((preset) =>
        providerSupportsPurpose(preset, "chat"),
      ),
    ).toBe(true);
  });
});
