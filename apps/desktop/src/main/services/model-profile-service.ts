import type { ConnectionService } from "../connections/connection-service";
import type {
  DiscoverModelsInput,
  ModelProfile,
  SaveModelProfileInput,
} from "@anypal/contracts";
import {
  HttpModelEndpoint,
  type ModelEndpointAdapter,
} from "../model/model-endpoint";
import { ModelCatalogService } from "./model-catalog-service";
import {
  resolveHeaderVariables,
  withCatalogBudgets,
  withCatalogModels,
  catalogEfforts,
  MODEL_PROVIDER_PRESETS,
} from "@anypal/model-catalog";
import type { ModelProfileRepository } from "../infrastructure/model-profile-repository";
import { ModelRuntimeFactory } from "../model/model-runtime-factory";
import type { AccountService } from "../vendor-accounts/account-service";
import type { ModelAdapter, StartRunInput } from "@anypal/contracts";

export class ModelProfileService {
  localEmbeddings?: import("./local-embedding-service").LocalEmbeddingService;
  private readonly runtime = new ModelRuntimeFactory(() => this.accounts);
  constructor(
    private readonly repository: ModelProfileRepository,
    readonly catalog = new ModelCatalogService(),
    private readonly endpoint: ModelEndpointAdapter = new HttpModelEndpoint(),
  ) {}

  connections?: ConnectionService;
  accounts?: AccountService;
  async list(): Promise<readonly ModelProfile[]> {
    const catalog = await this.catalog.list();
    return [
      ...(await this.repository.list()).map((p) =>
        withCatalogModels(p, catalog.models),
      ),
      ...((await this.connections?.profiles()) ?? []),
      ...((await this.accounts?.profiles()) ?? []),
    ];
  }

  setEnabled(id: string, enabled: boolean): Promise<ModelProfile> {
    return this.repository.setEnabled(id, enabled);
  }
  delete(id: string): Promise<void> {
    return this.repository.delete(id);
  }
  duplicate(id: string, name: string): Promise<ModelProfile> {
    return this.repository.duplicate(id, name);
  }

  async save(input: SaveModelProfileInput): Promise<ModelProfile> {
    const catalog = await this.catalog.list();
    const modelConfigurations = Object.fromEntries(
      Object.entries(input.modelConfigurations ?? {}).map(([id, config]) => {
        const known = catalogEfforts(
          catalog.models.find(
            (m) => m.providerId === input.providerId && m.id === id,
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
    return withCatalogModels(
      await this.repository.save({ ...input, modelConfigurations }),
      catalog.models,
    );
  }

  async discover(input: DiscoverModelsInput): Promise<readonly string[]> {
    const endpoint = await this.resolveEndpoint(input);
    const catalog = await this.catalog.list();
    const provider = MODEL_PROVIDER_PRESETS.find(
      (preset) =>
        preset.baseUrl.replace(/\/+$/, "") ===
        endpoint.baseUrl.replace(/\/+$/, ""),
    );
    return this.endpoint.discover(
      {
        ...endpoint,
        catalogModels: provider
          ? catalog.models.filter((model) => model.providerId === provider.id)
          : [],
      },
      input.seedModels,
    );
  }

  async test(input: DiscoverModelsInput & { model: string }) {
    const started = Date.now();
    await this.endpoint.test(await this.resolveEndpoint(input), input.model);
    return {
      model: input.model,
      checkedAt: new Date().toISOString(),
      elapsedMs: Date.now() - started,
    };
  }

  private async resolveEndpoint(input: DiscoverModelsInput) {
    const stored = input.profileId
      ? await this.repository.resolve(input.profileId)
      : undefined;
    const sameEndpoint =
      stored &&
      stored.baseUrl.replace(/\/+$/, "") === input.baseUrl.replace(/\/+$/, "");
    const apiKey =
      input.apiKey?.trim() || (sameEndpoint ? stored.apiKey : "") || "";
    return {
      ...(input.purpose ? { purpose: input.purpose } : {}),
      protocol: input.protocol,
      baseUrl: input.baseUrl,
      apiKey,
      headers: resolveHeaderVariables(
        input.headers ?? (sameEndpoint ? stored.headers : undefined) ?? {},
      ),
    };
  }

  async resolve(profileId: string) {
    const account = (await this.accounts?.profiles())?.find(
      (p) => p.id === profileId,
    );
    if (account) return { ...account, apiKey: "" };
    const external = (await this.connections?.profiles())?.find(
      (p) => p.id === profileId,
    );
    if (external) return { ...external, apiKey: "" };
    const [profile, catalog] = await Promise.all([
      this.repository.resolve(profileId),
      this.catalog.list(),
    ]);
    return withCatalogModels(
      withCatalogBudgets(profile, catalog.models),
      catalog.models,
    );
  }
  async supportsImages(profile: ModelProfile, model: string): Promise<boolean> {
    const override = profile.modelConfigurations?.[model]?.supportsImages;
    if (typeof override === "boolean") return override;
    const catalog = await this.catalog.list();
    return catalog.models.some(
      (item) =>
        item.providerId === profile.providerId &&
        item.id === model &&
        item.input.includes("image"),
    );
  }
  createAdapter(
    profile: Awaited<ReturnType<ModelProfileService["resolve"]>>,
    input: StartRunInput,
  ): ModelAdapter {
    return this.runtime.create(profile, input);
  }
}
