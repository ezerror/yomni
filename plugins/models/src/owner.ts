import type {
  ModelSelection,
  ModelProfile,
  ModelProviderPublication,
  SaveModelProfileInput,
  ResolvedModelSelection,
  ModelConversationOption,
  ModelConversationRequest,
  ModelConversationRequestPolicy,
} from "@yomni/contracts/model-profiles";
import {
  catalogEfforts,
  cliReasoningLevel,
  resolveCliModelVariant,
  withCatalogModels,
  withCatalogBudgets,
  modelEfforts,
  modelLabel,
  modelDefaultEffort,
  modelHarnesses,
  modelSupportsFastMode,
  harnessEfforts,
  withModelLifecycle,
} from "@yomni/model-catalog";
import { ModelCatalog } from "./catalog";
import { ModelProfileRepository } from "./profile-repository";
import { ModelProviders } from "./providers";
import { readJson, writeJson } from "./atomic-json";
import type {
  ModelEndpointSelection,
  ModelEndpointProviderReference,
} from "@yomni/contracts/model-endpoint";

export class ModelsOwner {
  private revision = 0;
  private readonly listeners = new Set<(value: { revision: number }) => void>();
  readonly providers = new ModelProviders(() => this.changed());
  private selectionQueue: Promise<unknown> = Promise.resolve();
  constructor(
    readonly profiles: ModelProfileRepository,
    readonly catalog: ModelCatalog,
    private readonly selectionPath: string,
    private readonly harnessCatalog?: () => Promise<
      readonly import("@yomni/contracts/model-profiles").AgentHarnessOption[]
    >,
  ) {}
  changed(): void {
    const value = { revision: ++this.revision };
    for (const listener of this.listeners) listener(value);
  }
  onChanged(listener: (value: { revision: number }) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  async list(): Promise<readonly ModelProfile[]> {
    const catalog = await this.catalog.list();
    const harnesses = await this.harnessCatalog?.();
    const local = await this.profiles.list();
    const localIds = new Set(local.map((profile) => profile.id));
    return [
      ...local.map((profile) =>
        withModelLifecycle(withCatalogModels(profile, catalog.models)),
      ),
      ...this.providers.profiles(),
    ].map((profile) => {
      if (
        !harnesses ||
        profile.connection?.kind === "agent" ||
        profile.purpose === "embedding"
      )
        return profile;
      let workerProtocols: ModelProviderPublication["workerProtocols"];
      try {
        workerProtocols = this.providers.resolve(
          profile,
          localIds.has(profile.id),
        ).workerProtocols;
      } catch {
        // Saved profiles stay editable while their provider is offline or ambiguous.
      }
      return {
        ...profile,
        harnesses: harnesses.filter(
          (harness) =>
            !harness.protocol || workerProtocols?.includes(harness.protocol),
        ),
      };
    });
  }
  async conversationOptions(): Promise<readonly ModelConversationOption[]> {
    return (await this.list())
      .filter((profile) => profile.enabled && profile.purpose !== "embedding")
      .flatMap((profile) =>
        [...new Set([profile.defaultModel, ...profile.models])]
          .filter(Boolean)
          .map((model) => ({
            id: `${profile.id}::${model}`,
            name: modelLabel(profile, model),
            provider: profile.name,
            vision:
              profile.modelConfigurations?.[model]?.supportsImages === true,
            efforts: modelEfforts(profile, model),
            defaultEffort: modelDefaultEffort(profile, model),
            ...(profile.connection?.kind === "agent"
              ? { agentRuntime: profile.connection.adapterId }
              : {}),
          })),
      );
  }
  async inspectConversationRequest(
    input: ModelConversationRequest,
  ): Promise<ModelConversationRequestPolicy> {
    if (input.workspaceGuard !== "allow") return {};
    const profileId = input.modelId?.split("::", 1)[0];
    const profile = (await this.list()).find(
      (item) => item.id === profileId && item.enabled,
    );
    if (profile?.connection?.kind !== "agent")
      throw new Error("Direct execution is only available for Agent models");
    const zh = input.locale?.toLowerCase().startsWith("zh");
    return {
      confirmation: {
        title: zh ? "确认画布执行权限" : "Confirm canvas execution access",
        message: zh
          ? "允许本次画布会话在所选目录之外直接执行操作？"
          : "Allow this canvas conversation to execute outside the selected directory?",
        detail: zh
          ? "这会为本次 Agent 执行放行工具权限请求；Codex 还会关闭工作区沙箱。请仅在信任当前请求时允许。"
          : "This allows tool permission requests for this Agent execution. Codex also disables its workspace sandbox. Allow only if you trust this request.",
        confirmLabel: zh ? "允许本次执行" : "Allow this execution",
        cancelLabel: zh ? "取消" : "Cancel",
      },
    };
  }
  async save(input: SaveModelProfileInput): Promise<ModelProfile> {
    const catalog = await this.catalog.list();
    const modelConfigurations = Object.fromEntries(
      Object.entries(input.modelConfigurations ?? {}).map(([id, config]) => {
        const known = catalogEfforts(
          catalog.models.find(
            (model) => model.providerId === input.providerId && model.id === id,
          ),
        );
        if (!known) return [id, config];
        const {
          reasoningEfforts: _levels,
          defaultReasoningEffort,
          ...rest
        } = config;
        return [
          id,
          {
            ...rest,
            ...(defaultReasoningEffort && known.includes(defaultReasoningEffort)
              ? { defaultReasoningEffort }
              : {}),
          },
        ];
      }),
    );
    const profile = withModelLifecycle(
      withCatalogModels(
        await this.profiles.save({ ...input, modelConfigurations }),
        catalog.models,
      ),
    );
    this.changed();
    return profile;
  }
  async resolve(selection: ModelSelection): Promise<ResolvedModelSelection> {
    let routes: ModelProfile["harnesses"];
    if (selection.harness) {
      const profile = (await this.list()).find(
        (item) => item.id === selection.profileId,
      );
      routes = profile?.harnesses;
      if (
        !modelHarnesses(profile, selection.model).some(
          (item) => item.id === selection.harness,
        )
      )
        throw new Error(
          "The selected harness is unavailable. Enable it or choose another harness.",
        );
    }
    const local = (await this.profiles.list()).find(
      (item) => item.id === selection.profileId,
    );
    const profile =
      local ??
      this.providers.profiles().find((item) => item.id === selection.profileId);
    selection = resolveCliModelVariant(profile, selection);
    if (
      !profile?.enabled ||
      profile.purpose === "embedding" ||
      !profile.models.includes(selection.model)
    )
      throw new Error("Selected model is unavailable");
    const catalog = await this.catalog.list();
    const resolved = local
      ? withModelLifecycle(
          withCatalogModels(
            withCatalogBudgets(profile, catalog.models),
            catalog.models,
          ),
        )
      : profile;
    const selectionProfile = routes
      ? { ...resolved, harnesses: routes }
      : resolved;
    if (
      selection.fastMode !== undefined &&
      !modelSupportsFastMode(
        selectionProfile,
        selection.model,
        selection.harness,
      )
    )
      throw new Error("Fast mode is unavailable for this model");
    if (resolved.connection?.kind === "agent") {
      const options =
        resolved.modelConfigurations?.[selection.model]?.cliReasoningOptions;
      if (
        selection.cliReasoning &&
        !options?.some((item) => item.id === selection.cliReasoning)
      )
        throw new Error("Selected CLI reasoning option is unavailable");
    } else {
      if (selection.cliReasoning)
        throw new Error("CLI reasoning requires a CLI model provider");
      if (
        !harnessEfforts(
          selectionProfile,
          selection.model,
          selection.harness,
        ).includes(selection.reasoningEffort)
      )
        throw new Error("Selected reasoning effort is unavailable");
    }
    return {
      profile: selectionProfile,
      selection,
      provider: this.providers.resolve(resolved, Boolean(local)),
    };
  }
  async resolveProfile(id: string): Promise<ModelProfile> {
    const local = (await this.profiles.list()).find(
      (profile) => profile.id === id,
    );
    if (local) {
      const catalog = await this.catalog.list();
      return withModelLifecycle(
        withCatalogModels(
          withCatalogBudgets(local, catalog.models),
          catalog.models,
        ),
      );
    }
    const external = this.providers
      .profiles()
      .find((profile) => profile.id === id);
    if (!external) throw new Error("Model profile is unavailable");
    return external;
  }
  async resolveTransport(
    profileId: string,
    model: string,
  ): Promise<
    import("@yomni/contracts/model-background-transport").ResolvedModelTransport
  > {
    const local = (await this.profiles.list()).some(
      (profile) => profile.id === profileId,
    );
    const profile = await this.resolveProfile(profileId);
    if (
      !profile.enabled ||
      !profile.models.includes(model) ||
      profile.connection?.kind === "agent"
    )
      throw new Error("Selected model transport is unavailable");
    return { profile, model, provider: this.providers.resolve(profile, local) };
  }
  async supportsImages(id: string, model: string): Promise<boolean> {
    const profile = await this.resolveProfile(id);
    const override = profile.modelConfigurations?.[model]?.supportsImages;
    if (typeof override === "boolean") return override;
    if (profile.modelCatalog?.[model])
      return profile.modelCatalog[model]!.input.includes("image");
    const catalog = await this.catalog.list();
    return catalog.models.some(
      (entry) =>
        entry.providerId === profile.providerId &&
        entry.id === model &&
        entry.input.includes("image"),
    );
  }
  async endpoint(
    input: ModelEndpointSelection,
  ): Promise<ModelEndpointProviderReference> {
    const profile = input.profileId
      ? await this.resolveProfile(input.profileId)
      : undefined;
    if (profile?.connection && profile.connection.kind !== "api")
      throw new Error("Configuration belongs to another model provider");
    if (
      profile?.runtimeProvider &&
      input.runtimeProvider &&
      (profile.runtimeProvider.owner !== input.runtimeProvider.owner ||
        profile.runtimeProvider.id !== input.runtimeProvider.id)
    )
      throw new Error(
        "Model endpoint provider binding does not match the saved profile",
      );
    return this.providers.endpoint(
      input.protocol,
      profile?.runtimeProvider ?? input.runtimeProvider,
    );
  }
  getDefault(): Promise<ModelSelection | null> {
    // Keep profile refreshes and settings updates ordered while replacing the file on Windows.
    const pending = this.selectionQueue.then(async () => {
      const saved = await readJson<ModelSelection | null>(this.selectionPath, null);
      if (!saved) return saved;
      const profile = this.providers.profiles().find((item) => item.id === saved.profileId);
      if (profile?.connection?.kind !== "agent") return saved;
      const current = resolveCliModelVariant(profile, saved);
      if (current !== saved || saved.cliReasoning) return current;
      const cliReasoning = cliReasoningLevel(
        profile.modelConfigurations?.[saved.model]?.cliReasoningOptions,
      );
      if (!cliReasoning) return saved;
      const initialized = { ...saved, cliReasoning };
      await writeJson(this.selectionPath, initialized);
      return initialized;
    });
    this.selectionQueue = pending.catch(() => {});
    return pending;
  }
  setDefault(value: ModelSelection | null): Promise<void> {
    const pending = this.selectionQueue.then(() =>
      writeJson(this.selectionPath, value),
    );
    this.selectionQueue = pending.catch(() => {});
    return pending.then(() => this.changed());
  }
  async flush(): Promise<void> {
    await Promise.all([
      this.profiles.flush(),
      this.catalog.flush(),
      this.selectionQueue,
    ]);
  }
  async close(): Promise<void> {
    await this.flush();
    this.providers.close();
    this.listeners.clear();
  }
}
