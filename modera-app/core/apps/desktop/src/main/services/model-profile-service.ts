import type { ConnectionService } from "../connections/connection-service";
import type {
  DiscoverModelsInput,
  ModelProfile,
  SaveModelProfileInput,
} from "@modera/contracts";
import {
  HttpModelEndpoint,
  type ModelEndpointAdapter,
} from "../model/model-endpoint";
import { ModelCatalogService } from "./model-catalog-service";
import {
  resolveHeaderVariables,
  withCatalogBudgets,
} from "@modera/model-catalog";
import type { ModelProfileRepository } from "../infrastructure/model-profile-repository";
import { createModelAdapter } from "../model/create-model-adapter";
import type { AccountService } from "../vendor-accounts/account-service";
import type { ModelAdapter, StartRunInput } from "@modera/contracts";

export class ModelProfileService {
  constructor(
    private readonly repository: ModelProfileRepository,
    readonly catalog = new ModelCatalogService(),
    private readonly endpoint: ModelEndpointAdapter = new HttpModelEndpoint(),
  ) {}

  connections?: ConnectionService;
  accounts?: AccountService;
  async list(): Promise<readonly ModelProfile[]> {
    return [
      ...(await this.repository.list()),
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

  save(input: SaveModelProfileInput): Promise<ModelProfile> {
    return this.repository.save(input);
  }

  async discover(input: DiscoverModelsInput): Promise<readonly string[]> {
    return this.endpoint.discover(
      await this.resolveEndpoint(input),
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
    return withCatalogBudgets(profile, catalog.models);
  }
  async supportsImages(profile: ModelProfile, model: string): Promise<boolean> {
    const override = profile.modelConfigurations?.[model]?.supportsImages;
    if (typeof override === "boolean") return override;
    const catalog = await this.catalog.list();
    return catalog.models.some(item => item.providerId === profile.providerId && item.id === model && item.input.includes("image"));
  }
  createAdapter(
    profile: Awaited<ReturnType<ModelProfileService["resolve"]>>,
    input: StartRunInput,
  ): ModelAdapter {
    if (profile.connection?.kind === "account") {
      const accounts = this.accounts;
      const accountId = profile.connection.accountId;
      if (!accounts) throw new Error("厂商账户服务不可用");
      return {
        async *stream(request) {
          const adapter = await accounts.adapter(
            accountId,
            input.selection.model,
            input.selection.reasoningEffort,
          );
          yield* adapter.stream(request);
        },
      };
    }
    return createModelAdapter(profile, input);
  }
}
