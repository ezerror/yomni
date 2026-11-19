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
  type ModelEndpointSelection,
  type ModelProviderUsage,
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
    input: ModelEndpointSelection,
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
    input: ModelEndpointSelection,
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
  async accountUsage(
    profile: Pick<ModelProfile, "id" | "protocol" | "runtimeProvider">,
    forceRefresh = false,
    scope?: ServiceCallScope,
  ): Promise<ModelProviderUsage> {
    const service = await this.endpoint(
      {
        profileId: profile.id,
        protocol: profile.protocol,
        ...(profile.runtimeProvider
          ? { runtimeProvider: profile.runtimeProvider }
          : {}),
      },
      scope,
    );
    return service.call(
      "accountUsage",
      { profileId: profile.id, forceRefresh },
      scope,
    ) as Promise<ModelProviderUsage>;
  }
  rename(
    id: string,
    name: string,
    scope?: ServiceCallScope,
  ): Promise<ModelProfile> {
    return this.ports.operations.call(
      "rename",
      { id, name },
      scope,
    ) as Promise<ModelProfile>;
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
