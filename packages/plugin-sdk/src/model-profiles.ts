import type { ModelAccountsClient } from "./model-accounts";
import type { ModelCliClient } from "./model-cli";
import { subscriptionModelProfileId } from "@yomni/contracts";
import type {
  ModelSupplierSnapshot,
  ModelSupplierSettings,
} from "@yomni/contracts/model-profiles";
import type {
  ServiceBinding,
  ServiceCallScope,
  ServiceHandle,
} from "@yomni/contracts/plugin";
import type {
  ModelProfile,
  SaveModelProfileInput,
  ModelSelection,
  ModelCatalogSnapshot,
  ResolvedModelSelection,
  ModelConversationOption,
  ModelConversationRequest,
  ModelConversationRequestPolicy,
} from "@yomni/contracts/model-profiles";
import {
  MODEL_ENDPOINT_CONTRACT,
  type ModelEndpointRequest,
  type ModelEndpointTestRequest,
  type ModelEndpointTestResult,
  type ModelEndpointProviderReference,
} from "@yomni/contracts/model-endpoint";
export * from "@yomni/contracts/model-profiles";
export * from "@yomni/contracts/model-endpoint";

/** Read-only model presentation and request policy, resolved by the model owner. */
export class ModelConversationClient {
  constructor(private readonly profiles: ServiceHandle) {}
  options(
    scope?: ServiceCallScope,
  ): Promise<readonly ModelConversationOption[]> {
    return this.profiles.call("conversationOptions", {}, scope) as Promise<
      readonly ModelConversationOption[]
    >;
  }
  inspectRequest(
    input: ModelConversationRequest,
    scope?: ServiceCallScope,
  ): Promise<ModelConversationRequestPolicy> {
    return this.profiles.call(
      "inspectConversationRequest",
      input,
      scope,
    ) as Promise<ModelConversationRequestPolicy>;
  }
}

export interface ModelProfilesClientPorts {
  readonly profiles: ServiceHandle;
  readonly operations: ServiceHandle;
  readonly catalog: ServiceHandle;
  readonly selection: ServiceHandle;
  readonly endpoints: ServiceHandle;
  readonly selectService?: (
    alias: string,
    binding: ServiceBinding,
    scope?: ServiceCallScope,
  ) => Promise<ServiceHandle>;
  readonly endpointAlias?: string;
}
/** Typed service consumer. Provider composition, credentials and persistence stay with their owners. */
export class ModelProfilesClient {
  readonly catalog: {
    list(scope?: ServiceCallScope): Promise<ModelCatalogSnapshot>;
    refresh(scope?: ServiceCallScope): Promise<ModelCatalogSnapshot>;
  };
  constructor(private readonly ports: ModelProfilesClientPorts) {
    this.catalog = {
      list: (scope) =>
        ports.catalog.call("list", {}, scope) as Promise<ModelCatalogSnapshot>,
      refresh: (scope) =>
        ports.operations.call(
          "refreshCatalog",
          {},
          scope,
        ) as Promise<ModelCatalogSnapshot>,
    };
  }
  harnesses(scope?: ServiceCallScope) {
    return this.ports.profiles.call("harnesses", {}, scope) as Promise<
      readonly import("@yomni/contracts/model-profiles").AgentHarnessOption[]
    >;
  }
  list(scope?: ServiceCallScope): Promise<readonly ModelProfile[]> {
    return this.ports.profiles.call("list", {}, scope) as Promise<
      readonly ModelProfile[]
    >;
  }
  save(
    input: SaveModelProfileInput,
    scope?: ServiceCallScope,
  ): Promise<ModelProfile> {
    return this.ports.operations.call(
      "save",
      input,
      scope,
    ) as Promise<ModelProfile>;
  }
  setEnabled(
    id: string,
    enabled: boolean,
    scope?: ServiceCallScope,
  ): Promise<ModelProfile> {
    return this.ports.operations.call(
      "setEnabled",
      { id, enabled },
      scope,
    ) as Promise<ModelProfile>;
  }
  delete(id: string, scope?: ServiceCallScope): Promise<void> {
    return this.ports.operations.call("delete", { id }, scope).then(() => {});
  }
  duplicate(
    id: string,
    name: string,
    scope?: ServiceCallScope,
  ): Promise<ModelProfile> {
    return this.ports.operations.call(
      "duplicate",
      { id, name },
      scope,
    ) as Promise<ModelProfile>;
  }
  resolveProfile(id: string, scope?: ServiceCallScope): Promise<ModelProfile> {
    return this.ports.profiles.call(
      "resolve",
      { id },
      scope,
    ) as Promise<ModelProfile>;
  }
  supportsImages(
    profile: ModelProfile | string,
    model: string,
    scope?: ServiceCallScope,
  ): Promise<boolean> {
    return this.ports.profiles.call(
      "supportsImages",
      { id: typeof profile === "string" ? profile : profile.id, model },
      scope,
    ) as Promise<boolean>;
  }
  resolveSelection(
    selection: ModelSelection,
    scope?: ServiceCallScope,
  ): Promise<ResolvedModelSelection> {
    return this.ports.selection.call(
      "resolve",
      selection,
      scope,
    ) as Promise<ResolvedModelSelection>;
  }
  getDefault(scope?: ServiceCallScope): Promise<ModelSelection | null> {
    return this.ports.profiles.call(
      "getDefault",
      {},
      scope,
    ) as Promise<ModelSelection | null>;
  }
  setDefault(
    selection: ModelSelection | null,
    scope?: ServiceCallScope,
  ): Promise<void> {
    return this.ports.operations
      .call("setDefault", { selection }, scope)
      .then(() => {});
  }
  subscribe(
    scope?: ServiceCallScope,
  ): AsyncIterableIterator<{ readonly revision: number }> {
    return this.ports.profiles.subscribe(
      "changed",
      scope,
    ) as AsyncIterableIterator<{ readonly revision: number }>;
  }
  async endpointProvider(
    input: ModelEndpointRequest,
    scope?: ServiceCallScope,
  ): Promise<ModelEndpointProviderReference> {
    const provider = (await this.ports.endpoints.call(
      "resolve",
      {
        protocol: input.protocol,
        ...(input.profileId ? { profileId: input.profileId } : {}),
        ...(input.runtimeProvider
          ? { runtimeProvider: input.runtimeProvider }
          : {}),
      },
      scope,
    )) as ModelEndpointProviderReference;
    if (
      provider.kind !== "api" ||
      !provider.service.id.startsWith(`${provider.owner}.`) ||
      provider.service.contract !== MODEL_ENDPOINT_CONTRACT.contract ||
      provider.service.apiVersion !== MODEL_ENDPOINT_CONTRACT.apiVersion ||
      (provider.service.transport ?? "clone") !== "clone"
    )
      throw new Error(
        "Model endpoint provider does not offer the required contract",
      );
    return provider;
  }
  private async endpoint(
    input: ModelEndpointRequest,
    scope?: ServiceCallScope,
  ): Promise<ServiceHandle> {
    if (!this.ports.selectService)
      throw new Error("Model endpoint service selection is unavailable");
    const provider = await this.endpointProvider(input, scope);
    return this.ports.selectService(
      this.ports.endpointAlias ?? "modelEndpoints",
      { provider: provider.owner, service: provider.service.id },
      scope,
    );
  }
  async discover(
    input: ModelEndpointRequest,
    scope?: ServiceCallScope,
  ): Promise<readonly string[]> {
    const service = await this.endpoint(input, scope);
    return service.call("discover", input, scope) as Promise<readonly string[]>;
  }
  async test(
    input: ModelEndpointTestRequest,
    scope?: ServiceCallScope,
  ): Promise<ModelEndpointTestResult> {
    const service = await this.endpoint(input, scope);
    return service.call(
      "test",
      input,
      scope,
    ) as Promise<ModelEndpointTestResult>;
  }
}

/** A single management client over public source contracts; never owns credentials or inference. */
export class ModelSuppliersClient {
  constructor(
    private readonly sources: {
      models: ModelProfilesClient;
      accounts: ModelAccountsClient;
      connections: ModelCliClient;
    },
  ) {}

  async list(): Promise<readonly ModelSupplierSnapshot[]> {
    const [profiles, accounts, connections, accountProfiles, adapters] =
      await Promise.all([
        this.sources.models.list(),
        this.sources.accounts.list().catch(() => []),
        this.sources.connections.list().catch(() => []),
        this.sources.accounts.profiles().catch(() => []),
        this.sources.connections.adapters().catch(() => []),
      ]);
    const result: ModelSupplierSnapshot[] = profiles
      .filter((p) => !p.connection || p.connection.kind === "api")
      .map((profile) => ({
        id: profile.id,
        kind: "api",
        sourceId: profile.id,
        profile,
        connected: null,
      }));
    for (const vendor of accounts)
      for (const account of vendor.accounts) {
        const published = accountProfiles.find((p) => p.id === account.id);
        const modelCatalog = Object.fromEntries(
          account.models.map((m) => [
            m.id,
            {
              id: m.id,
              name: m.name,
              providerId: account.vendorId,
              providerName: account.vendorName,
              input: m.supportsImages ? ["text", "image"] : ["text"],
              output: ["text"],
              ...(m.contextWindow > 0
                ? { contextWindow: m.contextWindow }
                : {}),
              ...(m.maxTokens > 0 ? { maxOutputTokens: m.maxTokens } : {}),
              reasoning: m.reasoningEfforts.some((e) => e !== "none"),
              reasoningEfforts: m.reasoningEfforts,
            },
          ]),
        );
        const profile: ModelProfile = {
          ...(published?.harnesses ? { harnesses: published.harnesses } : {}),
          id: account.id,
          name: account.label,
          providerId: account.vendorId,
          protocol:
            account.models[0]?.api === "anthropic-messages"
              ? "anthropic-messages"
              : "openai-chat",
          baseUrl: "",
          hasApiKey: false,
          connection: { kind: "account", accountId: account.id },
          enabled: account.enabled,
          models: account.selectedModelIds,
          defaultModel: account.selectedModelIds[0] ?? "",
          availableModels: account.models.map((m) => m.id),
          updatedAt: account.updatedAt,
          modelConfigurations: account.modelConfigurations ?? {},
          modelBudgets: account.modelBudgets ?? {},
          ...(account.defaultHarness
            ? { defaultHarness: account.defaultHarness }
            : {}),
          modelCatalog: { ...modelCatalog, ...published?.modelCatalog },
        };
        result.push({
          id: profile.id,
          kind: "account",
          sourceId: account.id,
          profile,
          connected: account.connected,
          identity: account.label,
        });
      }
    for (const connection of connections) {
      const settings = connection.subscription;
      if (!settings) continue;
      const info = connection.inspection;
      const id = subscriptionModelProfileId(connection.id);
      const providerId =
        adapters.find((a) => a.id === connection.adapterId)?.providerId ??
        connection.adapterId;
      const published = profiles.find((p) => p.id === id);
      const modelCatalog = Object.fromEntries(
        (info?.models ?? []).map((m) => [
          m.id,
          {
            id: m.id,
            name: m.name,
            providerId,
            providerName: providerId,
            input: m.images ? ["text", "image"] : ["text"],
            output: ["text"],
            reasoning: m.reasoningEfforts.some((e) => e !== "none"),
            reasoningEfforts: m.reasoningEfforts,
          },
        ]),
      );
      const profile: ModelProfile = {
        ...(published?.harnesses ? { harnesses: published.harnesses } : {}),
        id,
        name: connection.name,
        providerId,
        protocol: "openai-chat",
        baseUrl: "",
        hasApiKey: false,
        enabled: settings.enabled,
        models: settings.models,
        defaultModel: settings.models[0] ?? "",
        availableModels: info?.models.map((m) => m.id) ?? settings.models,
        modelConfigurations: settings.modelConfigurations ?? {},
        modelBudgets: settings.modelBudgets ?? {},
        ...(settings.defaultHarness
          ? { defaultHarness: settings.defaultHarness }
          : {}),
        connection: { kind: "account", accountId: connection.id },
        updatedAt: connection.updatedAt,
        modelCatalog: { ...modelCatalog, ...published?.modelCatalog },
      };
      result.push({
        id,
        kind: "subscription",
        sourceId: connection.id,
        profile,
        connected: info?.account.state === "connected",
        ...(info?.account.label ? { identity: info.account.label } : {}),
        ...(info?.account.plan ? { plan: info.account.plan } : {}),
        ...(info?.account.product ? { product: info.account.product } : {}),
        ...(info?.quota ? { quota: info.quota } : {}),
      });
    }
    return result;
  }

  async configure(
    supplier: ModelSupplierSnapshot,
    settings: ModelSupplierSettings,
  ): Promise<void> {
    if (supplier.kind === "api") {
      await this.sources.models.save({
        ...modelProfileInput(supplier.profile),
        ...settings,
        defaultModel: settings.models
          ? (settings.models[0] ?? "")
          : supplier.profile.defaultModel,
      });
    } else if (supplier.kind === "account") {
      await this.sources.accounts.configure(supplier.sourceId, {
        ...(settings.name === undefined ? {} : { label: settings.name }),
        ...(settings.enabled === undefined
          ? {}
          : { enabled: settings.enabled }),
        ...(settings.models === undefined
          ? {}
          : { selectedModelIds: settings.models }),
        ...(settings.defaultHarness === undefined
          ? {}
          : { defaultHarness: settings.defaultHarness }),
        ...(settings.modelConfigurations === undefined
          ? {}
          : { modelConfigurations: settings.modelConfigurations }),
        ...(settings.modelBudgets === undefined
          ? {}
          : { modelBudgets: settings.modelBudgets }),
      });
    } else {
      const connection = (await this.sources.connections.list()).find(
        (c) => c.id === supplier.sourceId,
      );
      if (!connection?.subscription)
        throw new Error("Refresh the supplier and try again");
      const subscription = {
        ...connection.subscription,
        ...(settings.enabled === undefined
          ? {}
          : { enabled: settings.enabled }),
        ...(settings.models === undefined ? {} : { models: settings.models }),
        ...(settings.modelConfigurations === undefined
          ? {}
          : { modelConfigurations: settings.modelConfigurations }),
        ...(settings.modelBudgets === undefined
          ? {}
          : { modelBudgets: settings.modelBudgets }),
      };
      if (settings.defaultHarness === null) delete subscription.defaultHarness;
      else if (settings.defaultHarness !== undefined)
        subscription.defaultHarness = settings.defaultHarness;
      await this.sources.connections.save({
        ...connection,
        name: settings.name ?? connection.name,
        subscription,
      });
    }
  }

  async refresh(supplier: ModelSupplierSnapshot): Promise<void> {
    if (supplier.kind === "subscription") {
      await this.sources.connections.inspect(supplier.sourceId);
      return;
    }
    if (supplier.kind === "account") {
      await this.sources.accounts.refresh(supplier.sourceId);
      return;
    }
    const p = supplier.profile;
    const ids = await this.sources.models.discover({
      profileId: p.id,
      purpose: p.purpose ?? "chat",
      protocol: p.protocol,
      baseUrl: p.baseUrl,
      ...(p.headers ? { headers: p.headers } : {}),
      seedModels: [],
    });
    await this.configure(supplier, {
      availableModels: [
        ...new Set([...ids, ...p.models, ...(p.manualModels ?? [])]),
      ],
    });
  }

  async remove(supplier: ModelSupplierSnapshot): Promise<void> {
    if (supplier.kind === "api")
      await this.sources.models.delete(supplier.sourceId);
    else if (supplier.kind === "account")
      await this.sources.accounts.remove(supplier.sourceId);
    else {
      const connection = (await this.sources.connections.list()).find(
        (c) => c.id === supplier.sourceId,
      );
      if (connection)
        await this.sources.connections.save({
          ...connection,
          subscription: undefined,
        });
    }
  }

  async duplicate(
    supplier: ModelSupplierSnapshot,
    name: string,
  ): Promise<ModelProfile> {
    if (supplier.kind !== "api")
      throw new Error("Account connections cannot be duplicated");
    return this.sources.models.duplicate(supplier.sourceId, name);
  }
}

/** Preserve all API settings while updating one management field. No secret read is required. */
export function modelProfileInput(
  profile: ModelProfile,
): SaveModelProfileInput {
  return {
    id: profile.id,
    name: profile.name,
    protocol: profile.protocol,
    baseUrl: profile.baseUrl,
    defaultModel: profile.defaultModel,
    models: profile.models,
    enabled: profile.enabled,
    defaultHarness: profile.defaultHarness ?? null,
    ...(profile.providerId ? { providerId: profile.providerId } : {}),
    ...(profile.purpose ? { purpose: profile.purpose } : {}),
    ...(profile.headers ? { headers: profile.headers } : {}),
    ...(profile.modelConfigurations
      ? { modelConfigurations: profile.modelConfigurations }
      : {}),
    ...(profile.modelBudgets ? { modelBudgets: profile.modelBudgets } : {}),
    ...(profile.availableModels
      ? { availableModels: profile.availableModels }
      : {}),
    ...(profile.manualModels ? { manualModels: profile.manualModels } : {}),
    ...(profile.contextInputBudget === undefined
      ? {}
      : { contextInputBudget: profile.contextInputBudget }),
    ...(profile.promptCaching === undefined
      ? {}
      : { promptCaching: profile.promptCaching }),
    ...(profile.runtimeProvider
      ? { runtimeProvider: profile.runtimeProvider }
      : {}),
  };
}
