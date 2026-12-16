import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join, relative, isAbsolute } from "node:path";
import { tmpdir } from "node:os";
import type { PluginManifest, ServiceHandle } from "@yomni/contracts/plugin";
import type {
  ModelProfile,
  ModelProviderReference,
  ResolvedModelSelection,
} from "@yomni/contracts/model-profiles";
import { PluginRuntime, parsePluginPackage } from "@yomni/plugin-host";
import pkg from "../package.json";
import declaration from "../yomni-manifest.json";
import { activate } from "../src/index";

const owner = parsePluginPackage(pkg, declaration).manifest;
const modelPermissions = [
  "yomni.models.read",
  "yomni.models.write",
  "yomni.models.use",
  "yomni.models.providers.publish",
  "yomni.models.credentials.read",
];
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
});
const manifest = (id: string): PluginManifest => ({
  apiVersion: 1,
  id,
  name: id,
  version: "1.0.0",
  main: "test.js",
  declarations: {},
  permissions: [],
});
const input = {
  name: "Example API",
  providerId: "example",
  protocol: "openai-chat",
  baseUrl: "https://example.com/v1/",
  defaultModel: "model-a",
  models: ["model-a"],
  modelConfigurations: { "model-a": { reasoningEfforts: ["none", "high"] } },
};
async function fixture(
  options: { secure?: boolean; restricted?: boolean } = {},
) {
  const root = await mkdtemp(join(tmpdir(), "yomni-model-owner-"));
  const selected = new Set([owner.id, "test.consumer"]);
  const runtime = new PluginRuntime(
    [],
    (id) => selected.has(id),
    async (id) => join(root, id),
  );
  cleanups.push(async () => {
    await runtime.close();
    const inside = relative(tmpdir(), root);
    if (!inside || inside.startsWith("..") || isAbsolute(inside))
      throw new Error("Unsafe test cleanup");
    await rm(root, { recursive: true, force: true });
  });
  const codecs = { encrypt: 0, decrypt: 0 };
  if (options.secure !== false) {
    selected.add("test.secure");
    runtime.add({
      manifest: {
        ...manifest("test.secure"),
        permissions: ["yomni.storage.read", "yomni.storage.write"],
        provides: {
          "test.secure.storage": {
            contract: "yomni.platform.secure-storage",
            apiVersion: 1,
          },
        },
      },
      load: async () => ({
        activate: async () => ({
          services: {
            "test.secure.storage": {
              contract: "yomni.platform.secure-storage",
              apiVersion: 1,
              methods: {
                status: {
                  requiredPermissions: ["yomni.storage.read"],
                  call: async () => ({ available: true }),
                },
                encrypt: {
                  requiredPermissions: ["yomni.storage.write"],
                  call: async (raw) => {
                    codecs.encrypt++;
                    return {
                      ciphertext: `os:${Buffer.from((raw as { value: string }).value).toString("base64")}`,
                    };
                  },
                },
                decrypt: {
                  requiredPermissions: ["yomni.storage.read"],
                  call: async (raw) => {
                    codecs.decrypt++;
                    return {
                      value: Buffer.from(
                        (raw as { ciphertext: string }).ciphertext.slice(3),
                        "base64",
                      ).toString(),
                    };
                  },
                },
              },
            },
          },
        }),
      }),
    });
  }
  runtime.add({ manifest: owner, load: async () => ({ activate }) });
  let services: Readonly<Record<string, ServiceHandle>> = {};
  runtime.add({
    manifest: {
      ...manifest("test.consumer"),
      permissions: options.restricted ? ["yomni.models.read"] : modelPermissions,
      consumes: Object.fromEntries(
        [
          "profiles",
          "operations",
          "catalog",
          "selection",
          "providers",
          "credentials",
        ].map((alias) => [
          alias,
          {
            contract: `yomni.models.${alias}`,
            apiVersion: 1,
            autoBind: true,
            ...(options.restricted ? { optional: true } : {}),
          },
        ]),
      ),
    },
    load: async () => ({
      activate: async (host) => {
        services = host.services!;
      },
    }),
  });
  await runtime.reconcile(selected);
  expect(
    runtime.list().find((status) => status.manifest.id === owner.id)?.state,
  ).toBe("active");
  const call = (service: string, method: string, value: unknown = {}) =>
    services[service]!.call(method, value);
  const apiProvider = async (id = "test.api") => {
    selected.add(id);
    runtime.add({
      manifest: {
        ...manifest(id),
        permissions: ["yomni.models.providers.publish"],
        consumes: {
          registry: {
            contract: "yomni.models.providers",
            apiVersion: 1,
            autoBind: true,
          },
        },
        provides: {
          [`${id}.transport`]: {
            contract: "test.model.transport",
            apiVersion: 1,
          },
        },
      },
      load: async () => ({
        activate: async (host) => {
          await host.services!.registry!.call("publish", {
            id: "api",
            kind: "api",
            protocols: ["openai-chat"],
            profiles: [],
            service: {
              id: `${id}.transport`,
              contract: "test.model.transport",
              apiVersion: 1,
            },
          });
          return {
            services: {
              [`${id}.transport`]: {
                contract: "test.model.transport",
                apiVersion: 1,
                methods: { describe: { call: async () => ({ provider: id }) } },
              },
            },
          };
        },
      }),
    });
    await runtime.reconcile(selected);
  };
  return {
    root,
    runtime,
    selected,
    call,
    codecs,
    apiProvider,
    handles: () => services,
  };
}

describe("independent model owner", () => {
  it("owns catalog refresh/cache and applies authoritative reasoning facts without persisting catalog overrides", async () => {
    const f = await fixture();
    const fetchCatalog = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            example: {
              name: "Example",
              models: {
                "model-a": {
                  name: "Model A",
                  capabilities: {
                    reasoning: {
                      supported: true,
                      effort: ["low", "high"],
                      default: { type: "effort", value: "high" },
                    },
                    tools: { supported: true },
                  },
                  limit: { context: 128000, output: 16000 },
                  modalities: { input: ["text", "image"], output: ["text"] },
                },
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );
    vi.stubGlobal("fetch", fetchCatalog);
    await Promise.all([
      f.call("operations", "refreshCatalog"),
      f.call("operations", "refreshCatalog"),
    ]);
    expect(fetchCatalog).toHaveBeenCalledTimes(1);
    const saved = (await f.call("operations", "save", input)) as ModelProfile;
    expect(saved.modelConfigurations?.["model-a"]).not.toHaveProperty(
      "reasoningEfforts",
    );
    expect(saved.modelCatalog?.["model-a"]).toMatchObject({
      reasoningEfforts: ["low", "high"],
      input: ["text", "image"],
    });
    await f.apiProvider();
    const selected = {
      profileId: saved.id,
      model: "model-a",
      reasoningEffort: "high",
    };
    const resolved = (await f.call(
      "selection",
      "resolve",
      selected,
    )) as ResolvedModelSelection;
    expect(resolved.profile.modelBudgets?.["model-a"]).toMatchObject({
      contextWindowTokens: 128000,
      maxOutputTokens: 16000,
    });
    const configured = await f.call("profiles", "resolve", { id: saved.id });
    expect(configured).not.toHaveProperty("apiKey");
    expect(
      await f.call("profiles", "supportsImages", {
        id: saved.id,
        model: "model-a",
      }),
    ).toBe(true);
    const choices = await f.call("profiles", "conversationOptions");
    expect(choices).toEqual([
      {
        id: `${saved.id}::model-a`,
        name: "model-a",
        provider: input.name,
        vision: false,
        efforts: ["low", "high"],
        defaultEffort: "high",
      },
    ]);
    expect(
      await f.call("profiles", "inspectConversationRequest", {
        modelId: `${saved.id}::model-a`,
        workspaceGuard: "ask",
      }),
    ).toEqual({});
    await expect(
      f.call("profiles", "inspectConversationRequest", {
        modelId: `${saved.id}::model-a`,
        workspaceGuard: "allow",
      }),
    ).rejects.toThrow("only available for Agent models");
    await expect(
      f.call("selection", "resolve", { ...selected, reasoningEffort: "none" }),
    ).rejects.toThrow("reasoning");
    const stored = JSON.parse(
      await readFile(join(f.root, owner.id, "profiles.json"), "utf8"),
    );
    expect(stored[0]).not.toHaveProperty("modelCatalog");
    await f.runtime.reconcile(new Set());
    await f.runtime.reconcile(f.selected);
    expect(
      ((await f.call("catalog", "list")) as { models: unknown[] }).models,
    ).toHaveLength(1);
    expect(fetchCatalog).toHaveBeenCalledTimes(1);
  });

  it("accepts CLI metadata through the same registry with native reasoning options and provider-owned budgets", async () => {
    const f = await fixture();
    const profile = {
      id: "cli.profile",
      name: "CLI profile",
      enabled: true,
      protocol: "openai-chat",
      baseUrl: "",
      hasApiKey: false,
      defaultModel: "model-a",
      models: ["model-a"],
      updatedAt: new Date().toISOString(),
      connection: {
        kind: "agent",
        adapterId: "example",
        instanceId: "instance-a",
      },
      modelConfigurations: {
        "model-a": {
          reasoningEfforts: [],
          cliReasoningOptions: [{ id: "balanced", label: "Balanced" }],
        },
      },
      modelBudgets: {
        "model-a": { contextWindowTokens: 64000, maxOutputTokens: 8000 },
      },
    };
    await f.call("providers", "publish", {
      id: "cli",
      kind: "cli",
      profiles: [profile],
      service: {
        id: "test.consumer.cli",
        contract: "test.cli.transport",
        apiVersion: 1,
      },
    });
    const selected = {
      profileId: profile.id,
      model: "model-a",
      reasoningEffort: "default",
      cliReasoning: "balanced",
    };
    const resolved = (await f.call(
      "selection",
      "resolve",
      selected,
    )) as ResolvedModelSelection;
    expect(resolved.provider.kind).toBe("cli");
    expect(resolved.profile.modelBudgets).toEqual(profile.modelBudgets);
    expect(await f.call("profiles", "conversationOptions")).toEqual([
      {
        id: "cli.profile::model-a",
        name: "model-a",
        provider: "CLI profile",
        vision: false,
        efforts: [],
        defaultEffort: "none",
        agentRuntime: "example",
      },
    ]);
    for (const locale of ["en", "zh-CN"]) {
      const policy = await f.call("profiles", "inspectConversationRequest", {
        modelId: "cli.profile::model-a",
        workspaceGuard: "allow",
        locale,
      });
      expect(policy).toMatchObject({
        confirmation: {
          title:
            locale === "en"
              ? "Confirm canvas execution access"
              : "确认画布执行权限",
        },
      });
    }
    await expect(
      f.call("selection", "resolve", { ...selected, cliReasoning: "unknown" }),
    ).rejects.toThrow("CLI reasoning");
  });

  it("resolves only a listed native variant in its own enabled profile without rewriting the preference", async () => {
    const f = await fixture();
    const profile = {
      id: "cli.profile", name: "CLI", enabled: true, protocol: "openai-chat",
      baseUrl: "", hasApiKey: false, updatedAt: new Date().toISOString(), defaultModel: "family", models: ["family"],
      connection: { kind: "agent", adapterId: "example", instanceId: "native" },
      modelConfigurations: {
        family: { cliReasoningOptions: [
          { id: "low", label: "Low", variantModelId: "family-low", isDefault: true },
          { id: "high", label: "High", variantModelId: "family-high" },
        ] },
      },
    };
    const publish = (changes = {}) => f.call("providers", "publish", {
      id: "cli", kind: "cli", profiles: [{ ...profile, ...changes }],
      service: { id: "test.consumer.cli", contract: "test.cli.transport", apiVersion: 1 },
    });
    await publish();
    const saved = { profileId: profile.id, model: "family-high", reasoningEffort: "none" };
    await f.call("operations", "setDefault", { selection: saved });
    const expected = { ...saved, model: "family", cliReasoning: "high" };
    expect(await f.call("profiles", "getDefault")).toEqual(expected);
    expect(await f.call("selection", "resolve", saved)).toMatchObject({ selection: expected });
    expect(await f.call("selection", "resolve", { ...saved, cliReasoning: "low" })).toMatchObject({
      selection: { ...expected, cliReasoning: "low" },
    });
    for (const changes of [{ model: "stale-high" }, { cliReasoning: "unsupported" }, { profileId: "other" }])
      await expect(f.call("selection", "resolve", { ...saved, ...changes })).rejects.toThrow("unavailable");
    await publish({ models: ["family", saved.model] });
    expect(await f.call("profiles", "getDefault")).toEqual(saved);
    expect(await f.call("selection", "resolve", saved)).toMatchObject({ selection: saved });
    await publish({ enabled: false });
    await expect(f.call("selection", "resolve", saved)).rejects.toThrow("unavailable");
  });

  it("keeps default reads ordered with overlapping settings updates", async () => {
    const f = await fixture();
    const saved = (await f.call("operations", "save", input)) as ModelProfile;
    const selection = { profileId: saved.id, model: "model-a", reasoningEffort: "high" };
    const results = await Promise.all([
      f.call("operations", "setDefault", { selection }),
      f.call("profiles", "getDefault"),
      f.call("operations", "setDefault", { selection: null }),
      f.call("profiles", "getDefault"),
    ]);
    expect(results[1]).toEqual(selection);
    expect(results[3]).toBeNull();
  });

  it("constructs and persists encrypted profiles without a runtime provider or host business object", async () => {
    const f = await fixture();
    const saved = (await f.call("operations", "save", {
      ...input,
      apiKey: "secret-value",
      runtimeProvider: { owner: "test.absent", id: "api" },
    })) as ModelProfile;
    expect(saved).toMatchObject({
      name: input.name,
      hasApiKey: true,
      baseUrl: "https://example.com/v1",
      runtimeProvider: { owner: "test.absent", id: "api" },
    });
    expect(saved).not.toHaveProperty("apiKey");
    const selection = {
      profileId: saved.id,
      model: "model-a",
      reasoningEffort: "high",
    };
    await f.call("operations", "setDefault", { selection });
    expect(await f.call("profiles", "getDefault")).toEqual(selection);
    await expect(f.call("selection", "resolve", selection)).rejects.toThrow(
      "provider unavailable",
    );
    const cleared = await f.call("operations", "save", {
      ...input,
      id: saved.id,
      runtimeProvider: null,
    });
    expect(cleared).not.toHaveProperty("runtimeProvider");
    const text = await readFile(
      join(f.root, owner.id, "profiles.json"),
      "utf8",
    );
    expect(text).not.toContain("secret-value");
    expect(text).toContain("os:");
    expect(f.codecs).toEqual({ encrypt: 1, decrypt: 0 });
    const duplicate = (await f.call("operations", "duplicate", {
      id: saved.id,
      name: "Copy",
    })) as ModelProfile;
    expect(duplicate).toMatchObject({
      name: "Copy",
      enabled: false,
      hasApiKey: true,
    });
    expect(f.codecs.decrypt).toBe(0);
    const resolved = await f.call("credentials", "resolve", { id: saved.id });
    expect(resolved).toMatchObject({
      apiKey: "secret-value",
      profile: { id: saved.id },
    });
    await f.runtime.reconcile(new Set());
    await f.runtime.reconcile(f.selected);
    expect(
      ((await f.call("profiles", "list")) as ModelProfile[]).map(
        (item) => item.id,
      ),
    ).toContain(saved.id);
    expect(await f.call("profiles", "getDefault")).toEqual(selection);
  });

  it("uses published API metadata only for real resolution, and revokes it with the provider activation", async () => {
    const f = await fixture();
    const saved = (await f.call("operations", "save", input)) as ModelProfile;
    const selection = {
      profileId: saved.id,
      model: "model-a",
      reasoningEffort: "high",
    };
    await expect(f.call("selection", "resolve", selection)).rejects.toThrow(
      "provider unavailable",
    );
    await f.apiProvider();
    const resolved = (await f.call(
      "selection",
      "resolve",
      selection,
    )) as ResolvedModelSelection;
    expect(resolved.provider).toEqual({
      owner: "test.api",
      id: "api",
      kind: "api",
      service: {
        id: "test.api.transport",
        contract: "test.model.transport",
        apiVersion: 1,
      },
    });
    await expect(
      f.call("selection", "resolve", { ...selection, model: "disabled" }),
    ).rejects.toThrow("unavailable");
    await expect(
      f.call("selection", "resolve", { ...selection, reasoningEffort: "max" }),
    ).rejects.toThrow("reasoning");
    f.selected.delete("test.api");
    await f.runtime.reconcile(f.selected);
    await expect(f.call("selection", "resolve", selection)).rejects.toThrow(
      "provider unavailable",
    );
    expect(await f.call("profiles", "list")).toHaveLength(1);
    f.selected.add("test.api");
    await f.runtime.reconcile(f.selected);
    expect(
      (
        (await f.call(
          "selection",
          "resolve",
          selection,
        )) as ResolvedModelSelection
      ).provider.owner,
    ).toBe("test.api");
  });

  it("keeps explicit provider references stable when multiple implementations are registered", async () => {
    const f = await fixture();
    const saved = (await f.call("operations", "save", {
      ...input,
      runtimeProvider: { owner: "test.api-b", id: "api" },
    })) as ModelProfile;
    await f.apiProvider("test.api-a");
    await f.apiProvider("test.api-b");
    const value = {
      profileId: saved.id,
      model: "model-a",
      reasoningEffort: "high",
    };
    expect(
      ((await f.call("selection", "resolve", value)) as ResolvedModelSelection)
        .provider.owner,
    ).toBe("test.api-b");
    const ambiguous = (await f.call(
      "operations",
      "save",
      input,
    )) as ModelProfile;
    await expect(
      f.call("selection", "resolve", { ...value, profileId: ambiguous.id }),
    ).rejects.toThrow("ambiguous");
  });

  it("retains projection registrations after RPC return, enforces ownership and supports explicit unpublish", async () => {
    const f = await fixture();
    const saved = (await f.call("operations", "save", input)) as ModelProfile;
    const profile: ModelProfile = {
      ...saved,
      id: "account.profile",
      connection: { kind: "account", accountId: "account-a" },
      baseUrl: "",
    };
    const publication = {
      id: "accounts",
      kind: "account",
      profiles: [profile],
      service: {
        id: "test.consumer.accounts",
        contract: "test.account.transport",
        apiVersion: 1,
      },
    };
    expect(await f.call("providers", "publish", publication)).toMatchObject({
      owner: "test.consumer",
      id: "accounts",
    });
    expect(await f.call("profiles", "list")).toHaveLength(2);
    const resolved = (await f.call("selection", "resolve", {
      profileId: profile.id,
      model: "model-a",
      reasoningEffort: "high",
    })) as ResolvedModelSelection;
    expect(resolved.provider.kind).toBe("account");
    await expect(
      f.call("providers", "publish", {
        ...publication,
        service: { ...publication.service, id: "other.plugin.transport" },
      }),
    ).rejects.toThrow("own service");
    await expect(
      f.call("providers", "publish", { ...publication, profiles: [saved] }),
    ).rejects.toThrow("Duplicate model profile owner");
    await expect(
      f.call("providers", "publish", {
        ...publication,
        profiles: [{ ...profile, apiKey: "must-not-leak" }],
      }),
    ).rejects.toThrow();
    await f.call("providers", "unpublish", { id: "accounts" });
    expect(await f.call("profiles", "list")).toHaveLength(1);
  });

  it("fails closed on secret writes without OS storage while metadata configuration stays available", async () => {
    const f = await fixture({ secure: false });
    expect(await f.call("operations", "save", input)).toMatchObject({
      hasApiKey: false,
    });
    await expect(
      f.call("operations", "save", { ...input, apiKey: "do-not-store" }),
    ).rejects.toThrow("secure storage is unavailable");
    expect(await f.call("profiles", "list")).toHaveLength(1);
  });

  it("enforces write/credential permissions through standard services", async () => {
    const f = await fixture({ restricted: true });
    expect(await f.call("profiles", "list")).toEqual([]);
    expect(f.handles().operations).toBeUndefined();
    expect(f.handles().credentials).toBeUndefined();
    expect(f.handles().providers).toBeUndefined();
    await expect(f.call("profiles", "save", input)).rejects.toThrow(
      "Unknown service method",
    );
  });

  it("publishes committed change events and makes stopped consumer handles unusable", async () => {
    const f = await fixture();
    let handle: ServiceHandle | undefined;
    const probe = "test.observer";
    f.selected.add(probe);
    f.runtime.add({
      manifest: {
        ...manifest(probe),
        permissions: ["yomni.models.read"],
        consumes: {
          profiles: {
            contract: "yomni.models.profiles",
            apiVersion: 1,
            autoBind: true,
          },
        },
      },
      load: async () => ({
        activate: async (context) => {
          handle = context.services!.profiles;
        },
      }),
    });
    await f.runtime.reconcile(f.selected);
    const events = handle!.subscribe("changed");
    const first = events.next();
    const saved = (await f.call("operations", "save", input)) as ModelProfile;
    expect((await first).value).toMatchObject({ revision: 1 });
    await f.call("operations", "setEnabled", { id: saved.id, enabled: false });
    expect((await events.next()).value).toMatchObject({ revision: 2 });
    f.selected.delete(probe);
    await f.runtime.reconcile(f.selected);
    await expect(handle!.call("list", {})).rejects.toThrow();
    await events.return?.();
  });
});
