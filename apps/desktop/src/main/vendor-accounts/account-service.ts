import type {
  Api,
  CredentialStore,
  Model,
  MutableModels,
} from "@earendil-works/pi-ai";
import type {
  CatalogModel,
  ModelProfile,
  ReasoningEffort,
  VendorAccount,
  VendorAccountProvider,
  VendorLoginEvent,
  VendorModel,
} from "@anypal/contracts";
import { AccountStore } from "./account-store";
import { AccountModelAdapter } from "./account-adapter";
import { AccountLogin } from "./account-login";
import { accountCatalogEntry } from "./vendor-account-catalog";
import type { ModelCatalogService } from "../services/model-catalog-service";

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
  constructor(
    private readonly store: AccountStore,
    private readonly emit: (event: VendorLoginEvent) => void,
    private readonly openExternal: (url: string) => Promise<void>,
    private createModels?: (credentials: CredentialStore) => MutableModels,
    private readonly modelCatalog?: ModelCatalogService,
  ) {}
  /** Stored profiles do not need the OAuth/provider SDK. Load it on actual use. */
  private initialize(): Promise<void> {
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
      this.catalog = this.createModels(emptyCredentials);
      this.login = new AccountLogin(
        this.store,
        this.catalog,
        (account) => this.collection(account),
        (accountId) => {
          this.collections.delete(accountId);
        },
        (vendorId, model) =>
          this.decorate(vendorId, publicModel(model, this.thinkingLevels)),
        this.emit,
        this.openExternal,
      );
    })().catch((cause) => {
      this.initialization = undefined;
      throw cause;
    }));
  }
  async start(vendorId: string) {
    await this.initialize();
    return this.login!.start(vendorId);
  }
  respond(loginId: string, promptId: string, value: string) {
    if (!this.login) throw new Error("登录请求不存在");
    this.login.respond(loginId, promptId, value);
  }
  cancel(loginId: string) {
    this.login?.cancel(loginId);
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
        loginLabel: provider.auth.oauth?.loginLabel ?? "登录账户",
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
    const models = await Promise.all(
      account.models.map((model) => this.decorate(account.vendorId, model)),
    );
    const selected = account.selectedModelIds.filter((id) =>
      models.some((model) => model.id === id),
    );
    const first = models.find((model) => model.id === selected[0]);
    return {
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
            contextWindowTokens: model.contextWindow,
            maxOutputTokens: model.maxTokens,
          },
        ]),
      ),
      modelConfigurations: Object.fromEntries(
        models.map((model) => [
          model.id,
          { reasoningEfforts: model.reasoningEfforts },
        ]),
      ),
      updatedAt: account.updatedAt,
    };
  }
  async adapter(
    accountId: string,
    modelId: string,
    reasoning: ReasoningEffort,
  ): Promise<AccountModelAdapter> {
    const account = (await this.store.list()).find(
      (item) => item.id === accountId && item.connected && item.enabled,
    );
    if (!account || !account.selectedModelIds.includes(modelId))
      throw new Error("厂商账户模型不可用");
    await this.initialize();
    const models = this.collection(account);
    let model = models.getModel(account.vendorId, modelId);
    if (!model) {
      await models.refresh({ providers: [account.vendorId] });
      model = models.getModel(account.vendorId, modelId);
    }
    if (!model) throw new Error("厂商账户模型已不可用，请刷新列表");
    return new AccountModelAdapter(models, model, reasoning);
  }
  async remove(accountId: string): Promise<void> {
    this.login?.cancelAccount(accountId);
    this.collections.delete(accountId);
    await this.store.remove(accountId);
  }
  async refresh(accountId: string): Promise<VendorAccount> {
    const account = (await this.store.list()).find(
      (item) => item.id === accountId && item.connected,
    );
    if (!account) throw new Error("厂商账户尚未连接");
    await this.initialize();
    const models = this.collection(account);
    const refreshed = await models.refresh({
      providers: [account.vendorId],
      force: true,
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
    return this.store.update(accountId, {
      models: available,
      selectedModelIds,
    });
  }
  async setModels(
    accountId: string,
    modelIds: readonly string[],
  ): Promise<VendorAccount> {
    const account = (await this.store.list()).find(
      (item) => item.id === accountId && item.connected,
    );
    if (!account) throw new Error("厂商账户尚未连接");
    const ids = [...new Set(modelIds)];
    if (ids.some((id) => !account.models.some((model) => model.id === id)))
      throw new Error("模型不属于此账户");
    return this.store.update(accountId, { selectedModelIds: ids });
  }
  async setEnabled(
    accountId: string,
    enabled: boolean,
  ): Promise<VendorAccount> {
    return this.store.update(accountId, { enabled });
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

  private collection(account: VendorAccount): MutableModels {
    const existing = this.collections.get(account.id);
    if (existing) return existing;
    const models = this.createModels!(this.credentialsFor(account));
    this.collections.set(account.id, models);
    return models;
  }
  private credentialsFor(account: VendorAccount): CredentialStore {
    const check = (vendorId: string) => {
      if (vendorId !== account.vendorId) throw new Error("账户凭据范围不匹配");
    };
    return {
      read: async (vendorId) => {
        check(vendorId);
        return this.store.credential(account.id);
      },
      list: async () =>
        (await this.store.credential(account.id))
          ? [{ providerId: account.vendorId, type: "oauth" as const }]
          : [],
      modify: (vendorId, fn) => {
        check(vendorId);
        const previous = this.chains.get(account.id) ?? Promise.resolve();
        const next = previous.then(async () => {
          const current = await this.store.credential(account.id);
          const changed = await fn(current);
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
      },
    };
  }
}
