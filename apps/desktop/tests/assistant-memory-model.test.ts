import { describe, expect, it, vi } from "vitest";
import { completeMemoryModel } from "../src/main/services/assistant-memory-model";
import type { ModelProfileService } from "../src/main/services/model-profile-service";
import type { AssistantMemorySettings, ModelAdapter } from "@anypal/contracts";

const selection = {
  profileId: "existing-account",
  model: "memory-model",
  reasoningEffort: "high" as const,
};
const settings: AssistantMemorySettings = {
  automatic: true,
  trigger: "idle",
  idleSeconds: 300,
  intervalSeconds: 3600,
  selection: null,
  maxTokens: 512,
  lightTimeoutSeconds: 120,
  heavyTimeoutSeconds: 300,
  thinking: "off",
  extraBody: {},
  maxRetries: 0,
  retryBackoffSeconds: 0,
  proactive: {
    enabled: false,
    activeStart: "09:00",
    activeEnd: "22:00",
    minIntervalHours: 5,
    maxIntervalHours: 24,
  },
};

describe("assistant memory host inference", () => {
  it("uses the existing host adapter, obeys the configured token limit and forwards cancellation", async () => {
    const stream = vi.fn(async function* (
      _request: Parameters<ModelAdapter["stream"]>[0],
    ) {
      yield { type: "text-delta" as const, text: '{"candidates":[]}' };
    });
    const createAdapter = vi.fn(() => ({ stream }));
    const models = {
      resolve: vi.fn(async () => ({
        id: selection.profileId,
        enabled: true,
        protocol: "openai-chat",
        modelConfigurations: {
          "memory-model": { reasoningEfforts: ["none", "high"] },
        },
      })),
      createAdapter,
    };
    const signal = new AbortController().signal;
    expect(
      await completeMemoryModel(
        models as unknown as ModelProfileService,
        selection,
        {
          prompt: "Extract the provided evidence",
          response_format: "json",
          max_tokens: 4096,
        },
        settings,
        signal,
      ),
    ).toBe('{"candidates":[]}');
    expect(createAdapter).toHaveBeenCalledWith(
      expect.objectContaining({
        modelBudgets: { "memory-model": { maxOutputTokens: 512 } },
      }),
      expect.objectContaining({
        selection: { ...selection, reasoningEffort: "none" },
      }),
    );
    expect(stream.mock.calls[0]?.[0]).toMatchObject({
      tools: [],
      signal,
      messages: [
        { role: "system", content: expect.stringContaining("JSON") },
        { role: "user", content: "Extract the provided evidence" },
      ],
    });
  });
  it("rejects unavailable agent transports and empty model output", async () => {
    const models = {
      resolve: vi.fn(async () => ({
        enabled: true,
        connection: { kind: "agent" },
      })),
      createAdapter: vi.fn(() => ({ stream: async function* () {} })),
    };
    await expect(
      completeMemoryModel(
        models as unknown as ModelProfileService,
        selection,
        { prompt: "Extract" },
        settings,
        new AbortController().signal,
      ),
    ).rejects.toThrow("available");
    models.resolve.mockResolvedValue({
      enabled: true,
      connection: undefined,
    } as never);
    await expect(
      completeMemoryModel(
        models as unknown as ModelProfileService,
        selection,
        { prompt: "Extract" },
        settings,
        new AbortController().signal,
      ),
    ).rejects.toThrow("no content");
  });
});
