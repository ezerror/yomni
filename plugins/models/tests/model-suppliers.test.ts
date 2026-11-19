import { describe, expect, it } from "vitest";
import type {
  AgentConnection,
  ConnectionAdapterDescriptor,
  ModelProfile,
  VendorAccount,
  VendorAccountProvider,
} from "@yomni/contracts";
import type { ServiceHandle } from "@yomni/contracts/plugin";
import { subscriptionModelProfileId } from "@yomni/contracts";
import {
  ModelProfilesClient,
  ModelSuppliersClient,
  modelProfileInput,
  MODEL_ENDPOINT_CONTRACT,
} from "../../../packages/plugin-sdk/src/model-profiles";
import { ModelAccountsClient } from "../../../packages/plugin-sdk/src/model-accounts";
import { ModelCliClient } from "../../../packages/plugin-sdk/src/model-cli";
const profile: ModelProfile = Object.freeze({
  id: "api",
  name: "API supplier",
  providerId: "example",
  protocol: "openai-chat",
  baseUrl: "https://api.example.test/v1",
  enabled: false,
  hasApiKey: true,
  models: Object.freeze(["selected"]),
  defaultModel: "selected",
  updatedAt: "2026-11-19",
  availableModels: Object.freeze(["selected", "discovered", "manual"]),
  manualModels: Object.freeze(["manual"]),
  headers: Object.freeze({ "x-route": "existing" }),
  runtimeProvider: Object.freeze({ owner: "example.transport", id: "custom" }),
  purpose: "embedding",
  contextInputBudget: 64000,
  promptCaching: true,
  defaultHarness: "example.engine",
  modelConfigurations: Object.freeze({
    selected: Object.freeze({
      alias: "Stored alias",
      defaultReasoningEffort: "low" as const,
    }),
  }),
  modelBudgets: Object.freeze({
    selected: Object.freeze({
      contextWindowTokens: 128000,
      maxOutputTokens: 8192,
    }),
  }),
});
const model = Object.freeze({
  id: "account-model",
  name: "Account model",
  api: "openai-codex-responses",
  baseUrl: "https://account.example.test",
  contextWindow: 128000,
  maxTokens: 8192,
  supportsImages: true,
  reasoningEfforts: Object.freeze(["low", "high"] as const),
});
const account: VendorAccount = Object.freeze({
  id: "account",
  vendorId: "vendor",
  vendorName: "Vendor",
  label: "Signed-in account",
  enabled: false,
  connected: true,
  models: Object.freeze([model]),
  selectedModelIds: Object.freeze([model.id]),
  updatedAt: "2026-11-19",
});
const accountProfile: ModelProfile = {
  ...profile,
  id: account.id,
  providerId: account.vendorId,
  name: account.label,
  purpose: "chat",
  connection: { kind: "account", accountId: account.id },
  models: account.selectedModelIds,
  defaultModel: model.id,
};
const connection: AgentConnection = Object.freeze({
  id: "connection",
  name: "CLI subscription",
  adapterId: "native-adapter",
  executable: "native-cli",
  launchArgs: Object.freeze(["--original"]),
  authentication: "isolated-cli",
  enabled: true,
  models: Object.freeze(["native-model"]),
  availableModels: Object.freeze(["native-model", model.id]),
  allowFastMode: false,
  updatedAt: "2026-11-19",
  subscription: Object.freeze({
    enabled: false,
    models: Object.freeze([model.id]),
    defaultHarness: "example.engine",
    modelConfigurations: Object.freeze({
      [model.id]: Object.freeze({ alias: "Subscription alias" }),
    }),
  }),
  inspection: Object.freeze({
    connected: true,
    account: Object.freeze({
      state: "connected",
      label: "subscriber@example.test",
      managed: true,
      subscription: true,
      plan: "pro",
      product: "ChatGPT",
    }),
    models: Object.freeze([
      {
        id: model.id,
        name: model.name,
        images: true,
        reasoningEfforts: model.reasoningEfforts,
      },
    ]),
    quota: Object.freeze({
      observedAt: 123,
      windows: Object.freeze([
        { minutes: 10080, remainingPercent: 65, resetsAt: 456 },
      ]),
      balance: "7.25",
      resetCredits: 2,
    }),
  }),
});
const adapter: ConnectionAdapterDescriptor = {
  id: connection.adapterId,
  name: "Native",
  executable: "native-cli",
  providerId: "vendor",
  protocol: "codex-app-server",
  capabilities: {
    subscriptionInference: true,
    isolatedLogin: true,
    modelDiscovery: true,
    manualModels: false,
    resume: true,
    approvals: true,
  },
};
function fixture(stalePublication = false) {
  const disconnected = {
    ...account,
    id: "disconnected",
    connected: false,
    enabled: true,
    label: "Sign-in required",
  };
  const vendors: readonly VendorAccountProvider[] = Object.freeze([
    {
      id: "vendor",
      name: "Vendor",
      loginLabel: "Sign in",
      accounts: Object.freeze([account, disconnected]),
    },
  ]);
  let connections: readonly AgentConnection[] = Object.freeze([
    connection,
    { ...connection, id: "native-only", subscription: undefined },
  ]);
  const local = {
    ...profile,
    id: "local",
    hasApiKey: false,
    baseUrl: "http://localhost:9000/v1",
  };
  const calls: { source: string; method: string; input: unknown }[] = [];
  const handle = (source: string): ServiceHandle => ({
    apiVersion: 1,
    async call(method, input) {
      calls.push({ source, method, input });
      if (source === "models" && method === "list")
        return Object.freeze([
          profile,
          local,
          accountProfile,
          ...(stalePublication
            ? [
                {
                  ...accountProfile,
                  id: subscriptionModelProfileId(connection.id),
                  name: "Stale published name",
                  enabled: true,
                  models: ["obsolete-model"],
                  defaultModel: "obsolete-model",
                  availableModels: ["obsolete-model"],
                  modelConfigurations: { [model.id]: { alias: "Stale alias" } },
                },
              ]
            : []),
        ]);
      if (source === "accounts" && method === "list") return vendors;
      if (source === "accounts" && method === "profiles")
        return Object.freeze([accountProfile]);
      if (source === "connections" && method === "list") return connections;
      if (source === "connections" && method === "adapters")
        return Object.freeze([adapter]);
      if (source === "connectionOperations" && method === "save") {
        const value = input as AgentConnection;
        connections = connections.map((row) =>
          row.id === value.id ? { ...value } : row,
        );
        return value;
      }
      if (source === "models" && method === "save") return input;
      if (source === "models" && method === "resolve")
        return {
          kind: "api",
          owner: "example.transport",
          service: {
            id: "example.transport.endpoint",
            ...MODEL_ENDPOINT_CONTRACT,
          },
        };
      if (source === "discovery" && method === "discover")
        return Object.freeze(["fresh", "selected"]);
      if (source === "accountOperations" && method === "configure")
        return account;
      return undefined;
    },
    async *stream() {},
    async *subscribe() {},
  });
  const models = handle("models"),
    accounts = handle("accounts"),
    ops = handle("accountOperations"),
    catalog = handle("connections");
  const client = new ModelSuppliersClient({
    models: new ModelProfilesClient({
      profiles: models,
      operations: models,
      catalog: models,
      selection: models,
      endpoints: models,
      selectService: async () => handle("discovery"),
    }),
    accounts: new ModelAccountsClient({
      catalog: accounts,
      operations: ops,
      login: ops,
    }),
    connections: new ModelCliClient({
      catalog,
      operations: handle("connectionOperations"),
    }),
  });
  return { client, calls, connections: () => connections };
}
describe("unified supplier management client", () => {
  it("uses source configuration instead of a stale published runtime snapshot", async () => {
    const f = fixture(true);
    const supplier = (await f.client.list()).find(
      (row) => row.kind === "subscription",
    )!;
    expect(supplier.profile).toMatchObject({
      name: connection.name,
      enabled: false,
      models: [model.id],
      defaultModel: model.id,
      availableModels: [model.id],
      modelConfigurations: { [model.id]: { alias: "Subscription alias" } },
    });
  });
  it("normalizes disabled API, accounts and subscriptions without treating configuration as a live connection", async () => {
    const f = fixture();
    const suppliers = await f.client.list();
    expect(suppliers.map((row) => row.id)).toEqual([
      "api",
      "local",
      "account",
      "disconnected",
      subscriptionModelProfileId(connection.id),
    ]);
    expect(suppliers.find((row) => row.id === "api")).toMatchObject({
      kind: "api",
      connected: null,
      profile: { enabled: false },
    });
    expect(suppliers.find((row) => row.id === "local")?.connected).toBeNull();
    expect(suppliers.find((row) => row.id === "account")).toMatchObject({
      kind: "account",
      connected: true,
      profile: { enabled: false },
    });
    expect(suppliers.find((row) => row.id === "disconnected")).toMatchObject({
      kind: "account",
      connected: false,
      profile: { models: [model.id], availableModels: [model.id] },
    });
    expect(
      suppliers.find((row) => row.id === "disconnected")?.profile
        .modelCatalog?.[model.id],
    ).toMatchObject({
      contextWindow: 128000,
      maxOutputTokens: 8192,
      input: ["text", "image"],
    });
    const sub = suppliers.find((row) => row.kind === "subscription");
    expect(sub).toMatchObject({
      identity: "subscriber@example.test",
      plan: "pro",
      product: "ChatGPT",
      quota: {
        balance: "7.25",
        resetCredits: 2,
        windows: [{ remainingPercent: 65 }],
      },
      profile: {
        enabled: false,
        modelConfigurations: { [model.id]: { alias: "Subscription alias" } },
      },
    });
    expect(JSON.stringify(suppliers)).not.toMatch(
      /access_token|refresh_token|encryptedCredential/,
    );
    expect(f.calls.map((row) => row.method)).not.toContain("credentials");
  });
  it("updates subscription models and settings while retaining native execution, then detaches only subscription reuse", async () => {
    const f = fixture();
    const supplier = (await f.client.list()).find(
      (row) => row.kind === "subscription",
    )!;
    await f.client.configure(supplier, {
      name: "Renamed",
      enabled: true,
      models: [],
      defaultHarness: null,
      modelConfigurations: { [model.id]: { alias: "Changed" } },
      modelBudgets: { [model.id]: { maxOutputTokens: 512 } },
    });
    expect(f.connections()[0]).toMatchObject({
      name: "Renamed",
      enabled: true,
      models: ["native-model"],
      allowFastMode: false,
      executable: "native-cli",
      launchArgs: ["--original"],
      authentication: "isolated-cli",
      subscription: {
        enabled: true,
        models: [],
        modelConfigurations: { [model.id]: { alias: "Changed" } },
        modelBudgets: { [model.id]: { maxOutputTokens: 512 } },
      },
    });
    expect(f.connections()[0]?.subscription?.defaultHarness).toBeUndefined();
    await f.client.remove(supplier);
    expect(f.connections()[0]?.subscription).toBeUndefined();
    expect(f.connections()[0]).toMatchObject({
      id: connection.id,
      enabled: true,
      models: ["native-model"],
      authentication: "isolated-cli",
    });
    expect(
      f.calls
        .filter((row) => row.source === "connectionOperations")
        .map((row) => row.method),
    ).toEqual(["save", "save"]);
  });
  it("keeps all API settings and ownership when saving one field or refreshing discovery", async () => {
    const f = fixture();
    const supplier = (await f.client.list()).find((row) => row.id === "api")!;
    await f.client.configure(supplier, { name: "Renamed API" });
    const saved = f.calls.find(
      (row) => row.source === "models" && row.method === "save",
    )!.input;
    expect(saved).toEqual({
      ...modelProfileInput(profile),
      name: "Renamed API",
    });
    expect(saved).toMatchObject({
      purpose: "embedding",
      runtimeProvider: profile.runtimeProvider,
      availableModels: profile.availableModels,
      manualModels: profile.manualModels,
      headers: profile.headers,
      contextInputBudget: 64000,
      promptCaching: true,
      defaultHarness: "example.engine",
      modelConfigurations: profile.modelConfigurations,
      modelBudgets: profile.modelBudgets,
    });
    expect(saved).not.toHaveProperty("hasApiKey");
    expect(saved).not.toHaveProperty("apiKey");
    expect(saved).not.toHaveProperty("updatedAt");
    await f.client.refresh(supplier);
    const refreshed = f.calls
      .filter((row) => row.source === "models" && row.method === "save")
      .at(-1)!.input;
    expect(refreshed).toMatchObject({
      ...modelProfileInput(profile),
      availableModels: ["fresh", "selected", "manual"],
    });
  });
  it("maps account configuration fields to the same public account operation", async () => {
    const f = fixture();
    const supplier = (await f.client.list()).find(
      (row) => row.id === "account",
    )!;
    await f.client.configure(supplier, {
      name: "Renamed account",
      enabled: true,
      models: [],
      defaultHarness: null,
      modelConfigurations: {},
    });
    expect(
      f.calls.find(
        (row) =>
          row.source === "accountOperations" && row.method === "configure",
      )?.input,
    ).toEqual({
      accountId: account.id,
      settings: {
        label: "Renamed account",
        enabled: true,
        selectedModelIds: [],
        defaultHarness: null,
        modelConfigurations: {},
      },
    });
  });
});
