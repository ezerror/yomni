import {
  anthropicStart,
  anthropicDone,
  anthropicStream,
} from "./fixtures/model-streams";
import { createApiModelAdapter } from "../src/main/model/pi-api-adapter";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MODEL_CATALOG_URL,
  catalogEfforts,
  modelDefaultEffort,
  modelEfforts,
  parseModelCatalog,
  validCatalogSnapshot,
  withCatalogModels,
} from "@anypal/model-catalog";
import type {
  ModelProfile,
  ReasoningEffort,
  RunId,
  SessionId,
} from "@anypal/contracts";
import { createModelAdapter } from "../src/main/model/create-model-adapter";
import { ModelCatalogService } from "../src/main/services/model-catalog-service";
import { ModelProfileService } from "../src/main/services/model-profile-service";
import { reconcileModel } from "../src/renderer/src/app/useGlobalModel";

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

describe("catalog reasoning", () => {
  it("uses exact provider/model capabilities, including max, toggle and default", () => {
    const models = parseModelCatalog(document);
    const resolved = withCatalogModels(
      {
        ...profile,
        modelConfigurations: {
          pro: { alias: "Alias", reasoningEfforts: ["medium"] as const },
        },
      },
      models,
    );
    expect(modelEfforts(resolved, "pro")).toEqual([
      "none",
      "low",
      "high",
      "max",
    ]);
    expect(modelDefaultEffort(resolved, "pro")).toBe("high");
    expect(models[0]?.input).toEqual(["text", "image", "audio", "pdf"]);
    expect(models[0]?.tools).toBe(true);
    expect(models[0]?.baseUrl).toBe(profile.baseUrl);
    expect(resolved.modelConfigurations.pro.reasoningEfforts).toEqual([
      "medium",
    ]);
    const custom = withCatalogModels(
      { ...resolved, providerId: "custom" },
      models,
    );
    expect(modelEfforts(custom, "pro")).toEqual(["medium"]);
    expect(
      reconcileModel(
        { profileId: profile.id, model: "pro", reasoningEffort: "medium" },
        [resolved],
      ).reasoningEffort,
    ).toBe("high");
    expect(
      reconcileModel({ profileId: "", model: "", reasoningEffort: "none" }, [
        resolved,
      ]).reasoningEffort,
    ).toBe("high");
  });
  it("does not invent off or effort controls for always-on and non-reasoning models", () => {
    expect(
      catalogEfforts({
        ...parseModelCatalog(document)[0]!,
        supportsReasoningToggle: false,
      }),
    ).toEqual(["low", "high", "max"]);
    expect(
      catalogEfforts({ ...parseModelCatalog(document)[0]!, reasoning: false }),
    ).toEqual(["none"]);
    expect(
      catalogEfforts({
        ...parseModelCatalog(document)[0]!,
        reasoningEfforts: [],
        supportsReasoningToggle: false,
      }),
    ).toEqual(["default"]);
  });
  it("rejects legacy catalogs and caches instead of upgrading them", () => {
    expect(() =>
      parseModelCatalog({
        vendor: {
          models: {
            chat: {
              name: "Chat",
              reasoning: true,
              reasoning_options: [{ type: "effort", values: ["high"] }],
            },
          },
        },
      }),
    ).toThrow("catalog");
    const models = parseModelCatalog(document);
    const snapshot = {
      source: MODEL_CATALOG_URL,
      updatedAt: new Date().toISOString(),
      models,
    };
    expect(validCatalogSnapshot(snapshot)).toBe(true);
    expect(
      validCatalogSnapshot({
        ...snapshot,
        source: "https://models.dev/api.json",
      }),
    ).toBe(false);
    const { reasoningEfforts: _levels, ...oldModel } = models[0]!;
    expect(validCatalogSnapshot({ ...snapshot, models: [oldModel] })).toBe(
      false,
    );
    expect(
      validCatalogSnapshot({
        ...snapshot,
        models: [{ ...models[0], reasoningEfforts: ["garbage"] }],
      }),
    ).toBe(false);
  });
  it("requests only the v2 endpoint and retains the snapshot if it fails", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(new Response("unavailable", { status: 503 }));
    vi.stubGlobal("fetch", fetch);
    const service = new ModelCatalogService();
    const previous = await service.list();
    await expect(service.refresh()).rejects.toThrow("HTTP 503");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0]).toBe(MODEL_CATALOG_URL);
    expect(await service.list()).toBe(previous);
  });
  it("rejects an obsolete unsupported effort before requesting the provider", () => {
    const resolved = {
      ...withCatalogModels(profile, parseModelCatalog(document)),
      apiKey: "",
    };
    expect(() =>
      createModelAdapter(resolved, {
        selection: {
          profileId: profile.id,
          model: "pro",
          reasoningEffort: "medium",
        },
      } as never),
    ).toThrow("disabled");
  });
  it("does not persist catalog restrictions over custom model settings", async () => {
    const save = vi.fn(async (input) => ({ ...profile, ...input }));
    const catalog = parseModelCatalog(document);
    const service = new ModelProfileService(
      { save } as never,
      { list: async () => ({ models: catalog }) } as never,
    );
    const configurations = {
      pro: {
        reasoningEfforts: ["medium"] as const,
        defaultReasoningEffort: "high" as const,
        alias: "My Pro",
      },
    };
    const known = await service.save({
      ...profile,
      modelConfigurations: configurations,
    });
    expect(save.mock.calls[0]?.[0].modelConfigurations.pro).toEqual({
      alias: "My Pro",
      defaultReasoningEffort: "high",
    });
    expect(modelDefaultEffort(known, "pro")).toBe("high");
    await service.save({
      ...profile,
      providerId: "custom",
      modelConfigurations: configurations,
    });
    expect(save.mock.calls[1]?.[0].modelConfigurations).toEqual(configurations);
  });
});

const request = {
  sessionId: "s" as SessionId,
  runId: "r" as RunId,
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
      const adapter = createApiModelAdapter({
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
      for await (const _ of createApiModelAdapter({
        protocol: "anthropic-messages",
        baseUrl: "https://api.anthropic.com",
        apiKey: "",
        model: "claude",
        reasoningEffort,
        supportsReasoningToggle: true,
      }).stream(request)) {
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
