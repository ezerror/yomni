import type {
  Api,
  CredentialStore,
  Model,
  MutableModels,
} from "@earendil-works/pi-ai";
import type {
  VendorAccount,
  VendorAccountSettings,
  VendorAccountProvider,
  VendorLoginEvent,
  VendorModel,
} from "@yomni/contracts/model-accounts";
import { AccountStore } from "./account-store";
import { PiModelAdapter, type ModelAdapter } from "@yomni/model-transport";
import { AccountLogin } from "./account-login";
import { accountCatalogEntry } from "./vendor-account-catalog";
import type {
  CatalogModel,
  ModelProfile,
  ReasoningEffort,
  ModelCatalogSnapshot,
  ModelProviderKey,
} from "@yomni/contracts/model-profiles";
interface ModelCatalogService {
  list(): Promise<ModelCatalogSnapshot>;
}

const emptyCredentials: CredentialStore = {
  read: async () => undefined,
  list: async () => [],
  modify: async (_id, fn) => fn(undefined),
  delete: async () => undefined,
};
type ThinkingLevels =
  (typeof import("@earendil-works/pi-ai"))["getSupportedThinkingLevels"];
const reasoningEfforts = (
  model: Model<Api>,
  levels: ThinkingLevels,
): ReasoningEffort[] =>
  model.reasoning
    ? [
        "none",
        ...levels(model).filter(
          (level): level is Exclude<ReasoningEffort, "none" | "default"> =>
            level !== "off",
        ),
      ]
    : ["none"];
const publicModel = (
  model: Model<Api>,
  levels: ThinkingLevels,
): VendorModel => ({
  id: model.id,
  name: model.name,
  api: model.api,
  baseUrl: model.baseUrl,
  contextWindow: model.contextWindow,
  maxTokens: model.maxTokens,
  supportsImages: model.input.includes("image"),
  reasoningEfforts: reasoningEfforts(model, levels),
});
/**
 * models.dev owns the facts published about a vendor's models, so its values win
 * over the pi-ai baseline (a generated snapshot that lags new releases). Wire
 * fields stay untouched: they describe the endpoint, not the model.
 */
const withCatalogFacts = (
  model: VendorModel,
  entry: CatalogModel | undefined,
): VendorModel =>
  entry === undefined
    ? model
    : {
        ...model,
        name: entry.name,
        supportsImages: entry.input.includes("image"),
        ...(entry.contextWindow === undefined
          ? {}
          : { contextWindow: entry.contextWindow }),
        ...(entry.maxOutputTokens === undefined
          ? {}
          : { maxTokens: entry.maxOutputTokens }),
      };

/** Each signed-in row owns its own credential store and provider model collection. */
export class AccountService {
  private catalog!: MutableModels;
  private initialization: Promise<void> | undefined;
  private thinkingLevels!: ThinkingLevels;
  private readonly collections = new Map<string, MutableModels>();
  private login?: AccountLogin;
  private readonly chains = new Map<string, Promise<unknown>>();
  private readonly inferences = new Map<string, AbortController>();
  private closed = false;
  constructor(
    private readonly store: AccountStore,
    private readonly emit: (event: VendorLoginEvent) => void,
    private readonly openExternal: (url: string) => Promise<void>,
    private createModels?: (credentials: CredentialStore) => MutableModels,
    private readonly modelCatalog?: ModelCatalogService,
    private readonly signal: AbortSignal = new AbortController().signal,
    private readonly changed: () => void = () => {},
    private readonly runtimeProvider?: ModelProviderKey,
  ) {}
  /** Stored profiles do not need the OAuth/provider SDK. Load it on actual use. */
  private initialize(): Promise<void> {
    this.signal.throwIfAborted();
    if (this.closed)
      return Promise.reject(new Error("Account owner is closed"));
    return (this.initialization ??= (async () => {
      const pi = await import("@earendil-works/pi-ai");
      this.thinkingLevels = pi.getSupportedThinkingLevels;
      if (!this.createModels) {
        const { builtinModels } = await import(
          "@earendil-works/pi-ai/providers/all"
        );
        this.createModels = (credentials) =>
          builtinModels({
            credentials,
            modelsStore: new pi.InMemoryModelsStore(),
          });
      }
      const { registerBunOAuthFlows } = await import(
        "@earendil-works/pi-ai/bun-oauth"
      );
      registerBunOAuthFlows();
      this.signal.throwIfAborted();
      if (this.closed) throw new Error("Account owner is closed");
      this.catalog = this.createModels(emptyCredentials);
      this.login = new AccountLogin(
        this.store,
        this.catalog,
        (account, signal) => this.collection(account, signal),
        (accountId) => this.revoke(accountId),
        (vendorId, model) =>
          this.decorate(vendorId, publicModel(model, this.thinkingLevels)),
        this.emit,
        this.openExternal,
        this.signal,
      );
    })().catch((cause) => {
      this.initialization = undefined;
      throw cause;
    }));
  }
  async start(
    vendorId: string,
    owner: string,
    ownerSignal?: AbortSignal,
    authorizationSignal?: AbortSignal,
  ) {
    await this.initialize();
    return this.login!.start(vendorId, owner, ownerSignal, authorizationSignal);
  }
  respond(
    loginId: string,
    promptId: string,
    value: string,
    owner: string,
    ownerSignal?: AbortSignal,
  ) {
    if (!this.login) throw new Error("Account sign-in is unavailable");
    this.login.respond(loginId, promptId, value, owner, ownerSignal);
  }
  cancel(loginId: string, owner: string, ownerSignal?: AbortSignal) {
    this.login?.cancel(loginId, owner, ownerSignal);
  }
  status(loginId: string, owner: string, ownerSignal?: AbortSignal) {
    if (!this.login) throw new Error("Account login is unavailable");
    return this.login.status(loginId, owner, ownerSignal);
  }
  async list(): Promise<readonly VendorAccountProvider[]> {
    await this.initialize();
    const accounts = await this.store.list();
    return this.catalog
      .getProviders()
      .filter((provider) => provider.auth.oauth)
      .map((provider) => ({
        id: provider.id,
        name: provider.auth.oauth?.name ?? provider.name,
        loginLabel: provider.auth.oauth?.loginLabel ?? "Sign in",
        accounts: accounts.filter(
          (account) => account.vendorId === provider.id,
        ),
      }));
  }
  async profiles(): Promise<readonly ModelProfile[]> {
    const accounts = (await this.store.list()).filter(
      (account) => account.connected,
    );
    return Promise.all(accounts.map((account) => this.profileFor(account)));
  }
  private async profileFor(account: VendorAccount): Promise<ModelProfile> {
    const catalog = await this.modelCatalog?.list();
    const models = account.models.map((model) =>
      withCatalogFacts(
        model,
        catalog &&
          accountCatalogEntry(catalog.models, account.vendorId, model.id),
      ),
    );
    const selected = account.selectedModelIds.filter((id) =>
      models.some((model) => model.id === id),
    );
    const first = models.find((model) => model.id === selected[0]);
    return {
      ...(this.runtimeProvider
        ? { runtimeProvider: this.runtimeProvider }
        : {}),
      ...(catalog
        ? {
            modelCatalog: Object.fromEntries(
              models.flatMap((model) => {
                const entry = accountCatalogEntry(
                  catalog.models,
                  account.vendorId,
                  model.id,
                );
                return entry ? [[model.id, entry]] : [];
              }),
            ),
          }
        : {}),
      ...(account.defaultHarness
        ? { defaultHarness: account.defaultHarness }
        : {}),
      id: account.id,
      name: account.label,
      providerId: account.vendorId,
      connection: { kind: "account" as const, accountId: account.id },
      protocol:
        first?.api === "anthropic-messages"
          ? ("anthropic-messages" as const)
          : ("openai-chat" as const),
      baseUrl: first?.baseUrl ?? "https://account.invalid",
      enabled: account.enabled,
      hasApiKey: false,
      defaultModel: selected[0] ?? "",
      models: selected,
      availableModels: models.map((model) => model.id),
      modelBudgets: Object.fromEntries(
        models.map((model) => [
          model.id,
          {
            ...(model.contextWindow > 0
              ? { contextWindowTokens: model.contextWindow }
              : {}),
            ...(model.maxTokens > 0
              ? { maxOutputTokens: model.maxTokens }
              : {}),
            ...account.modelBudgets?.[model.id],
          },
        ]),
      ),
      modelConfigurations: Object.fromEntries(
        models.map((model) => [
          model.id,
          {
            reasoningEfforts: model.reasoningEfforts,
            ...(model.supportsImages === undefined
              ? {}
              : { supportsImages: model.supportsImages }),
            ...account.modelConfigurations?.[model.id],
          },
        ]),
      ),
      updatedAt: account.updatedAt,
    };
  }
  async adapter(
    accountId: string,
    modelId: string,
    reasoning: ReasoningEffort,
    signal?: AbortSignal,
  ): Promise<ModelAdapter> {
    const account = (await this.store.list()).find(
      (item) => item.id === accountId && item.connected && item.enabled,
    );
    if (!account || !account.selectedModelIds.includes(modelId))
      throw new Error("The account model is unavailable");
    const accountSignal = this.inferenceSignal(account.id);
    const active = AbortSignal.any([
      this.signal,
      accountSignal,
      ...(signal ? [signal] : []),
    ]);
    active.throwIfAborted();
    await this.initialize();
    const models = this.collection(account);
    let model = models.getModel(account.vendorId, modelId);
    if (!model) {
      await models.refresh({ providers: [account.vendorId], signal: active });
      model = models.getModel(account.vendorId, modelId);
    }
    if (!model)
      throw new Error("Refresh the account model list before trying again");
    active.throwIfAborted();
    const config = account.modelConfigurations?.[modelId];
    const budget = account.modelBudgets?.[modelId];
    const configured = {
      ...model,
      ...(config?.supportsImages === undefined
        ? {}
        : {
            input: config.supportsImages
              ? (["text", "image"] as ("text" | "image")[])
              : (["text"] as ("text" | "image")[]),
          }),
      ...(budget?.contextWindowTokens === undefined
        ? {}
        : { contextWindow: budget.contextWindowTokens }),
      ...(budget?.maxOutputTokens === undefined
        ? {}
        : { maxTokens: budget.maxOutputTokens }),
    };
    const adapter = new PiModelAdapter(models, configured, reasoning);
    return {
      async *stream(request) {
        const cap = budget?.maxOutputTokens;
        yield* adapter.stream({
          ...request,
          ...(cap === undefined
            ? {}
            : {
                maxOutputTokens: Math.min(request.maxOutputTokens ?? cap, cap),
              }),
          signal: AbortSignal.any([request.signal, active]),
        });
      },
    };
  }
  inferenceSignal(accountId: string): AbortSignal {
    this.signal.throwIfAborted();
    if (this.closed) throw new Error("Account owner is closed");
    let controller = this.inferences.get(accountId);
    if (!controller)
      this.inferences.set(accountId, (controller = new AbortController()));
    return controller.signal;
  }
  private revoke(accountId: string): void {
    this.inferences.get(accountId)?.abort(new Error("Account is unavailable"));
    this.inferences.delete(accountId);
    this.collections.delete(accountId);
  }
  async remove(accountId: string): Promise<void> {
    this.login?.cancelAccount(accountId);
    this.revoke(accountId);
    await this.store.remove(accountId);
  }
  async refresh(
    accountId: string,
    signal?: AbortSignal,
  ): Promise<VendorAccount> {
    const account = (await this.store.list()).find(
      (item) => item.id === accountId && item.connected,
    );
    if (!account) throw new Error("Sign in to this model account first");
    const signalScope = AbortSignal.any([
      this.signal,
      this.inferenceSignal(accountId),
      ...(signal ? [signal] : []),
    ]);
    signalScope.throwIfAborted();
    await this.initialize();
    const models = this.collection(account);
    const refreshed = await models.refresh({
      providers: [account.vendorId],
      force: true,
      signal: signalScope,
    });
    const failure = refreshed.errors.get(account.vendorId);
    if (failure) throw failure;
    const available = await Promise.all(
      (await models.getAvailable(account.vendorId)).map((model) =>
        this.decorate(
          account.vendorId,
          publicModel(model, this.thinkingLevels),
        ),
      ),
    );
    const selectedModelIds = account.selectedModelIds.filter((id) =>
      available.some((model) => model.id === id),
    );
    signalScope.throwIfAborted();
    return this.store.update(accountId, {
      models: available,
      selectedModelIds,
    });
  }
  async configure(
    accountId: string,
    settings: VendorAccountSettings,
  ): Promise<VendorAccount> {
    const account = (await this.store.list()).find(
      (item) => item.id === accountId,
    );
    if (!account) throw new Error("Model account not found");
    const available = new Set(account.models.map((model) => model.id));
    const configured = [
      ...Object.keys(settings.modelConfigurations ?? {}),
      ...Object.keys(settings.modelBudgets ?? {}),
    ];
    if (
      configured.some((id) => !available.has(id)) ||
      settings.selectedModelIds?.some((id) => !available.has(id))
    )
      throw new Error("The model does not belong to this account");
    const { defaultHarness, ...rest } = settings;
    const patch = {
      ...Object.fromEntries(
        Object.entries(rest).filter(([, value]) => value !== undefined),
      ),
      ...(defaultHarness === undefined
        ? {}
        : { defaultHarness: defaultHarness ?? "" }),
      ...(settings.selectedModelIds
        ? { selectedModelIds: [...new Set(settings.selectedModelIds)] }
        : {}),
    };
    this.revoke(accountId);
    return this.store.update(accountId, patch);
  }
  async setModels(
    accountId: string,
    modelIds: readonly string[],
  ): Promise<VendorAccount> {
    const account = (await this.store.list()).find(
      (item) => item.id === accountId && item.connected,
    );
    if (!account) throw new Error("Sign in to this model account first");
    const ids = [...new Set(modelIds)];
    if (ids.some((id) => !account.models.some((model) => model.id === id)))
      throw new Error("The model does not belong to this account");
    return this.store.update(accountId, { selectedModelIds: ids });
  }
  async setEnabled(
    accountId: string,
    enabled: boolean,
  ): Promise<VendorAccount> {
    if (!enabled) this.revoke(accountId);
    return this.store.update(accountId, { enabled });
  }
  async rename(accountId: string, label: string): Promise<VendorAccount> {
    return this.store.update(accountId, { label });
  }
  async close(): Promise<void> {
    this.closed = true;
    for (const controller of this.inferences.values()) controller.abort();
    await this.initialization?.catch(() => {});
    await this.login?.close();
    await Promise.allSettled([...this.chains.values()]);
    await this.store.flush();
    this.inferences.clear();
    this.collections.clear();
  }
  async flush(): Promise<void> {
    await Promise.allSettled([...this.chains.values()]);
    await this.store.flush();
  }

  /**
   * Apply models.dev facts to one account model. A catalog that is missing or
   * unreadable degrades to the pi-ai baseline instead of failing the listing.
   */
  private async decorate(
    vendorId: string,
    model: VendorModel,
  ): Promise<VendorModel> {
    if (!this.modelCatalog) return model;
    try {
      const snapshot = await this.modelCatalog.list();
      return withCatalogFacts(
        model,
        accountCatalogEntry(snapshot.models, vendorId, model.id),
      );
    } catch {
      return model;
    }
  }

  private collection(
    account: VendorAccount,
    signal?: AbortSignal,
  ): MutableModels {
    const existing = this.collections.get(account.id);
    if (existing) return existing;
    const models = this.createModels!(this.credentialsFor(account, signal));
    this.collections.set(account.id, models);
    return models;
  }
  private credentialsFor(
    account: VendorAccount,
    signal?: AbortSignal,
  ): CredentialStore {
    const accountSignal = this.inferenceSignal(account.id);
    const check = (vendorId: string) => {
      this.signal.throwIfAborted();
      accountSignal.throwIfAborted();
      signal?.throwIfAborted();
      if (this.closed) throw new Error("Account owner is closed");
      if (vendorId !== account.vendorId)
        throw new Error("Account credential scope mismatch");
    };
    return {
      read: async (vendorId) => {
        check(vendorId);
        return this.store.credential(account.id);
      },
      list: async () => {
        check(account.vendorId);
        return (await this.store.credential(account.id))
          ? [{ providerId: account.vendorId, type: "oauth" as const }]
          : [];
      },
      modify: (vendorId, fn) => {
        check(vendorId);
        const previous = this.chains.get(account.id) ?? Promise.resolve();
        const next = previous.then(async () => {
          check(vendorId);
          const current = await this.store.credential(account.id);
          const changed = await fn(current);
          check(vendorId);
          return changed === undefined
            ? current
            : this.store.setCredential(account.id, changed);
        });
        this.chains.set(
          account.id,
          next.catch(() => undefined),
        );
        return next;
      },
      delete: async (vendorId) => {
        check(vendorId);
        await this.store.clearCredential(account.id);
        this.changed();
      },
    };
  }
}
