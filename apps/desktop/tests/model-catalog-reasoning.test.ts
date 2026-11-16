import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { modelOwnerFixture } from "./fixtures/model-owner";

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MODEL_CATALOG_URL,
  catalogEfforts,
  modelDefaultEffort,
  modelEfforts,
  parseModelCatalog,
  validCatalogSnapshot,
  withCatalogModels,
} from "@yomni/model-catalog";
import {
  profile,
  document,
} from "../../../tools/test-fixtures/catalog-reasoning";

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
  it("rejects an unsupported effort before requesting the provider", async () => {
    const root = await mkdtemp(join(tmpdir(), "yomni-reasoning-owner-"));
    const f = await modelOwnerFixture(root, {
      list: async () => ({
        source: MODEL_CATALOG_URL,
        updatedAt: new Date().toISOString(),
        models: parseModelCatalog(document),
      }),
    });
    try {
      const saved = await f.client.save({
        name: profile.name,
        protocol: profile.protocol,
        baseUrl: profile.baseUrl,
        providerId: profile.providerId!,
        models: profile.models,
        defaultModel: profile.defaultModel,
      });
      const fetcher = vi.fn();
      vi.stubGlobal("fetch", fetcher);
      const adapter = f.client.createAdapter(saved, {
        selection: {
          profileId: saved.id,
          model: "pro",
          reasoningEffort: "medium",
        },
      } as never);
      await expect(
        (async () => {
          for await (const _ of adapter.stream({
            messages: [],
            tools: [],
            signal: new AbortController().signal,
          } as never)) {
          }
        })(),
      ).rejects.toThrow("reasoning effort");
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      await f.close();
      await rm(root, { recursive: true, force: true });
    }
  });
  it("does not persist catalog restrictions over custom model settings", async () => {
    const root = await mkdtemp(join(tmpdir(), "yomni-reasoning-config-"));
    const f = await modelOwnerFixture(root, {
      list: async () => ({
        source: MODEL_CATALOG_URL,
        updatedAt: new Date().toISOString(),
        models: parseModelCatalog(document),
      }),
    });
    try {
      const configurations = {
        pro: {
          reasoningEfforts: ["medium"] as const,
          defaultReasoningEffort: "high" as const,
          alias: "My Pro",
        },
      };
      const input = {
        name: profile.name,
        protocol: profile.protocol,
        baseUrl: profile.baseUrl,
        providerId: profile.providerId!,
        models: profile.models,
        defaultModel: profile.defaultModel,
      };
      const known = await f.client.save({
        ...input,
        modelConfigurations: configurations,
      });
      const rows = JSON.parse(
        await readFile(join(root, "profiles.json"), "utf8"),
      );
      expect(rows[0].modelConfigurations.pro).toEqual({
        alias: "My Pro",
        defaultReasoningEffort: "high",
      });
      expect(modelDefaultEffort(known, "pro")).toBe("high");
      const custom = {
        pro: {
          ...configurations.pro,
          defaultReasoningEffort: "medium" as const,
        },
      };
      await f.client.save({
        ...input,
        providerId: "custom",
        modelConfigurations: custom,
      });
      const saved = JSON.parse(
        await readFile(join(root, "profiles.json"), "utf8"),
      );
      expect(saved[1].modelConfigurations).toEqual(custom);
    } finally {
      await f.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
