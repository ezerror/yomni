import { describe, expect, it, vi } from "vitest";
import type { ModelSelection, PluginTextModel } from "@anypal/contracts";
import type { AssistantMemorySettings } from "../shared/types";
import { completeMemoryModel } from "../src/memory-model";
import type { BackgroundModelsClient } from "@anypal/plugin-sdk/background-models";

const selection: ModelSelection = {
  profileId: "saved-account",
  model: "text-model",
  reasoningEffort: "high",
};
const metadata: PluginTextModel = {
  id: "saved-account/text-model",
  label: "Account model",
  provider: "Provider",
  reasoningEfforts: ["none", "high"],
  defaultReasoningEffort: "high",
  supportsExtraBody: false,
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
function fixture(models: readonly PluginTextModel[] = [metadata]) {
  const complete = vi.fn(async () => ({ text: '{"candidates":[]}' }));
  return {
    api: {
      listTextModels: async () => models,
      complete,
    } satisfies Pick<BackgroundModelsClient, "listTextModels" | "complete">,
    complete,
  };
}

describe("plugin memory model port", () => {
  it("uses the shared background API for an account model with JSON, output budget, reasoning and cancellation", async () => {
    const { api, complete } = fixture();
    const signal = new AbortController().signal;
    expect(
      await completeMemoryModel(
        api,
        selection,
        {
          prompt: "Extract synthetic evidence",
          system: "Use the evidence",
          tier: "heavy",
          response_format: "json",
        },
        settings,
        signal,
      ),
    ).toBe('{"candidates":[]}');
    expect(complete).toHaveBeenCalledWith(
      {
        modelId: metadata.id,
        prompt: "Extract synthetic evidence",
        system: "Use the evidence",
        maxOutputTokens: 512,
        reasoningEffort: "none",
        responseFormat: "json",
        timeoutMs: 300000,
      },
      signal,
    );
  });

  it("keeps an explicit memory model separate from its assistant fallback and uses declared model defaults", async () => {
    const alternate = {
      ...metadata,
      id: "api/other",
      defaultReasoningEffort: "none" as const,
    };
    const { api, complete } = fixture([metadata, alternate]);
    await completeMemoryModel(
      api,
      selection,
      { prompt: "Synthetic", max_tokens: 1024 },
      {
        ...settings,
        selection: {
          profileId: "api",
          model: "other",
          reasoningEffort: "none",
        },
        maxTokens: 0,
        thinking: "auto",
      },
      new AbortController().signal,
    );
    expect(complete).toHaveBeenLastCalledWith(
      expect.objectContaining({
        modelId: "api/other",
        maxOutputTokens: 1024,
        reasoningEffort: "none",
      }),
      expect.anything(),
    );
    await completeMemoryModel(
      api,
      undefined,
      { prompt: "Synthetic" },
      { ...settings, thinking: "auto" },
      new AbortController().signal,
    );
    expect(complete).toHaveBeenLastCalledWith(
      expect.objectContaining({
        modelId: metadata.id,
        reasoningEffort: "high",
      }),
      expect.anything(),
    );
  });

  it("only sends custom parameters for an API model advertising support", async () => {
    const { api, complete } = fixture();
    await expect(
      completeMemoryModel(
        api,
        selection,
        { prompt: "Synthetic" },
        { ...settings, extraBody: { temperature: 0 } },
        new AbortController().signal,
      ),
    ).rejects.toThrow("API model");
    expect(complete).not.toHaveBeenCalled();
    const ordinary = fixture([{ ...metadata, supportsExtraBody: true }]);
    await completeMemoryModel(
      ordinary.api,
      selection,
      { prompt: "Synthetic" },
      { ...settings, thinking: "on", extraBody: { temperature: 0 } },
      new AbortController().signal,
    );
    expect(ordinary.complete).toHaveBeenCalledWith(
      expect.objectContaining({
        reasoningEffort: "high",
        extraBody: { temperature: 0 },
      }),
      expect.anything(),
    );
  });

  it("does not substitute another model for an unavailable saved choice or accept late cancelled output", async () => {
    const { api, complete } = fixture([]);
    await expect(
      completeMemoryModel(
        api,
        selection,
        { prompt: "Synthetic" },
        settings,
        new AbortController().signal,
      ),
    ).rejects.toThrow("available memory model");
    expect(complete).not.toHaveBeenCalled();
    await expect(
      completeMemoryModel(
        undefined,
        selection,
        { prompt: "Synthetic" },
        settings,
        new AbortController().signal,
      ),
    ).rejects.toThrow("Configure");
    const cancelled = new AbortController();
    const late = fixture();
    late.complete.mockImplementationOnce(async () => {
      cancelled.abort(new Error("Plugin stopped"));
      return { text: "late" };
    });
    await expect(
      completeMemoryModel(
        late.api,
        selection,
        { prompt: "Synthetic" },
        settings,
        cancelled.signal,
      ),
    ).rejects.toThrow("Plugin stopped");
  });
});
