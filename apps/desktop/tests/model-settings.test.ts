import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  parseModelCatalog,
  withCatalogBudgets,
  modelLabel,
  modelEfforts,
  validateModelHeaders,
} from "@anypal/model-catalog";
import { ModelCatalogService } from "../src/main/services/model-catalog-service";
import { ModelProfileRepository } from "../src/main/infrastructure/model-profile-repository";
import { ModelProfileService } from "../src/main/services/model-profile-service";
import type {
  DiscoverModelsInput,
  ModelProfile,
  SaveModelProfileInput,
} from "@anypal/contracts";
import {
  discoverModelsSchema,
  saveModelProfileSchema,
} from "../src/main/ipc/model-schemas";

const paths: string[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(
    paths.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});
const document = {
  vendor: {
    name: "Vendor",
    models: {
      chat: {
        name: "Chat",
        limit: { context: 128000, output: 8192 },
        modalities: { input: ["text", "image"], output: ["text"] },
        capabilities: { reasoning: { supported: true } },
      },
    },
  },
};
const profile: ModelProfile = {
  id: "profile",
  name: "Service",
  providerId: "vendor",
  baseUrl: "https://example.test",
  protocol: "openai-chat",
  models: ["chat"],
  defaultModel: "chat",
  enabled: true,
  hasApiKey: false,
  updatedAt: "",
};

describe("model settings boundaries", () => {
  it("uses catalog output facts only for an exact provider endpoint during discovery", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pal-discovery-"));
    paths.push(dir);
    const repository = new ModelProfileRepository(join(dir, "models.json"), {
      encrypt: (value) => value,
      decrypt: (value) => value,
    });
    const catalog = new ModelCatalogService();
    vi.spyOn(catalog, "list").mockResolvedValue({
      source: "test",
      updatedAt: "",
      models: [
        {
          providerId: "openai",
          providerName: "OpenAI",
          id: "specialized",
          name: "Specialized",
          input: ["text"],
          output: ["audio"],
        },
      ],
    });
    const service = new ModelProfileService(repository, catalog);
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ data: [{ id: "specialized" }] })),
      ),
    );
    const request = { protocol: "openai-chat" as const, seedModels: [] };
    expect(
      await service.discover({
        ...request,
        baseUrl: "https://api.openai.com/v1/",
      }),
    ).toEqual([]);
    expect(
      await service.discover({ ...request, baseUrl: "https://relay.test/v1" }),
    ).toEqual(["specialized"]);
  });

  it("persists embedding services and probes their embedding endpoint", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pal-embedding-"));
    paths.push(dir);
    const repository = new ModelProfileRepository(join(dir, "models.json"), {
      encrypt: (value) => value,
      decrypt: (value) => value,
    });
    const input = saveModelProfileSchema.parse({
      name: "Vectors",
      purpose: "embedding",
      protocol: "openai-chat",
      baseUrl: "https://example.test/v1",
      models: ["text-embedding-3-small"],
      defaultModel: "text-embedding-3-small",
    });
    const saved = await repository.save(input as SaveModelProfileInput);
    expect((await repository.resolve(saved.id)).purpose).toBe("embedding");
    expect((await repository.duplicate(saved.id, "Copy")).purpose).toBe(
      "embedding",
    );
    const service = new ModelProfileService(repository);
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ data: [{ id: "text-embedding-3-small" }] }),
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [{ embedding: [0.1, 0.2] }] })),
      );
    vi.stubGlobal("fetch", fetch);
    const request = discoverModelsSchema.parse({
      purpose: "embedding",
      protocol: "openai-chat",
      baseUrl: saved.baseUrl,
      seedModels: [],
    });
    expect(await service.discover(request as DiscoverModelsInput)).toEqual([
      "text-embedding-3-small",
    ]);
    await service.test({
      ...(request as DiscoverModelsInput),
      model: "text-embedding-3-small",
    });
    expect(fetch.mock.calls[1]?.[0]).toBe("https://example.test/v1/embeddings");
    expect(JSON.parse(fetch.mock.calls[1]?.[1].body)).toMatchObject({
      model: "text-embedding-3-small",
    });
  });
  it("keeps catalog defaults separate and never overwrites user budgets", () => {
    const catalog = parseModelCatalog(document);
    const configured = {
      ...profile,
      modelBudgets: { chat: { maxOutputTokens: 4096 } },
    };
    const result = withCatalogBudgets(configured, catalog);
    expect(result.modelBudgets.chat).toEqual({
      contextWindowTokens: 128000,
      maxOutputTokens: 4096,
    });
    expect(configured.modelBudgets.chat).toEqual({ maxOutputTokens: 4096 });
    expect(
      withCatalogBudgets({ ...profile, providerId: "proxy" }, catalog)
        .modelBudgets?.chat,
    ).toEqual({});
    expect(() => parseModelCatalog({ error: "unavailable" })).toThrow();
  });
  it("uses aliases only for display and honors per-model reasoning levels", () => {
    const configured = {
      ...profile,
      modelConfigurations: {
        chat: { alias: "Quick", reasoningEfforts: ["none", "high"] as const },
      },
    };
    expect(modelLabel(configured, "chat")).toBe("Quick");
    expect(configured.models).toEqual(["chat"]);
    expect(modelEfforts(configured, "chat")).toEqual(["none", "high"]);
    expect(modelLabel(configured, "toString")).toBe("toString");
  });
  it("retains the last good catalog when refresh fails and reloads its disk cache", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pal-catalog-"));
    paths.push(dir);
    const service = new ModelCatalogService(join(dir, "catalog.json"));
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(document)))
      .mockResolvedValueOnce(new Response("{}"));
    vi.stubGlobal("fetch", fetch);
    const updated = await service.refresh();
    await expect(service.refresh()).rejects.toThrow("catalog");
    expect(await service.list()).toEqual(updated);
    expect(
      await new ModelCatalogService(join(dir, "catalog.json")).list(),
    ).toEqual(updated);
  });
  it("rejects secrets and CRLF in custom public headers", () => {
    expect(() => validateModelHeaders({ Authorization: "secret" })).toThrow();
    expect(() =>
      validateModelHeaders({ "x-project": "ok\r\nAuthorization: secret" }),
    ).toThrow();
    expect(() =>
      validateModelHeaders({ "x-project": "project-a" }),
    ).not.toThrow();
  });
  it("persists ordered models and overrides without leaking the key or writing during probes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pal-settings-"));
    paths.push(dir);
    const file = join(dir, "models.json");
    const repository = new ModelProfileRepository(file, {
      encrypt: (value) => Buffer.from(value).toString("base64"),
      decrypt: (value) => Buffer.from(value, "base64").toString(),
    });
    const { id, ...input } = profile;
    const saved = await repository.save({
      ...input,
      name: "Test",
      models: ["second", "chat"],
      modelConfigurations: {
        chat: {
          alias: "Alias",
          reasoningEfforts: ["high"],
          defaultReasoningEffort: "high",
        },
      },
      headers: { "x-project": "one" },
      apiKey: "test-secret",
    });
    expect(saved.models).toEqual(["second", "chat"]);
    expect(saved.modelConfigurations?.chat?.alias).toBe("Alias");
    const before = await readFile(file, "utf8");
    const service = new ModelProfileService(repository);
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [{ id: "remote" }] })),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ choices: [{ message: { content: "OK" } }] }),
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [] })));
    vi.stubGlobal("fetch", fetch);
    const request = {
      profileId: saved.id,
      protocol: saved.protocol,
      baseUrl: saved.baseUrl,
      seedModels: [],
    };
    expect(await service.discover(request)).toEqual(["remote"]);
    await service.test({ ...request, model: "chat" });
    expect(await readFile(file, "utf8")).toBe(before);
    expect(before).not.toContain("test-secret");
    await service.discover({ ...request, baseUrl: "https://other.test" });
    expect(fetch.mock.calls[2]?.[1].headers).not.toHaveProperty(
      "Authorization",
    );
    await expect(
      repository.save({ ...saved, baseUrl: "https://other.test", apiKey: "" }),
    ).rejects.toThrow("endpoint");
  });
});
