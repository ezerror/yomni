import type {
  ModelSelection,
  ModelProfile,
  SaveModelProfileInput,
  ResolvedModelSelection,
} from "@anypal/contracts/model-profiles";
import {
  catalogEfforts,
  withCatalogModels,
  withCatalogBudgets,
  modelEfforts,
} from "@anypal/model-catalog";
import { ModelCatalog } from "./catalog";
import { ModelProfileRepository } from "./profile-repository";
import { ModelProviders } from "./providers";
import { readJson, writeJson } from "./atomic-json";

export class ModelsOwner {
  private revision = 0;
  private readonly listeners = new Set<(value: { revision: number }) => void>();
  readonly providers = new ModelProviders(() => this.changed());
  private selectionWrites: Promise<unknown> = Promise.resolve();
  constructor(
    readonly profiles: ModelProfileRepository,
    readonly catalog: ModelCatalog,
    private readonly selectionPath: string,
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
    return [
      ...(await this.profiles.list()).map((profile) =>
        withCatalogModels(profile, catalog.models),
      ),
      ...this.providers.profiles(),
    ];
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
    const profile = withCatalogModels(
      await this.profiles.save({ ...input, modelConfigurations }),
      catalog.models,
    );
    this.changed();
    return profile;
  }
  async resolve(selection: ModelSelection): Promise<ResolvedModelSelection> {
    const local = (await this.profiles.list()).find(
      (item) => item.id === selection.profileId,
    );
    const profile =
      local ??
      this.providers.profiles().find((item) => item.id === selection.profileId);
    if (
      !profile?.enabled ||
      profile.purpose === "embedding" ||
      !profile.models.includes(selection.model)
    )
      throw new Error("Selected conversation model is unavailable");
    const catalog = await this.catalog.list();
    const resolved = local
      ? withCatalogModels(
          withCatalogBudgets(profile, catalog.models),
          catalog.models,
        )
      : profile;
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
        !modelEfforts(resolved, selection.model).includes(
          selection.reasoningEffort,
        )
      )
        throw new Error("Selected reasoning effort is unavailable");
    }
    return {
      profile: resolved,
      selection,
      provider: this.providers.resolve(resolved, Boolean(local)),
    };
  }
  async getDefault(): Promise<ModelSelection | null> {
    return readJson<ModelSelection | null>(this.selectionPath, null);
  }
  setDefault(value: ModelSelection | null): Promise<void> {
    const pending = this.selectionWrites.then(() =>
      writeJson(this.selectionPath, value),
    );
    this.selectionWrites = pending.catch(() => {});
    return pending.then(() => this.changed());
  }
  async flush(): Promise<void> {
    await Promise.all([
      this.profiles.flush(),
      this.catalog.flush(),
      this.selectionWrites,
    ]);
  }
  async close(): Promise<void> {
    await this.flush();
    this.providers.close();
    this.listeners.clear();
  }
}
