import { randomUUID } from "node:crypto";
import {
  validateModelBudget,
  validateModelHeaders,
  REASONING_EFFORTS,
} from "@yomni/model-catalog";
import type {
  ModelProfile,
  SaveModelProfileInput,
} from "@yomni/contracts/model-profiles";
import { readJson, writeJson } from "./atomic-json";

interface StoredModelProfile extends Omit<ModelProfile, "hasApiKey"> {
  readonly encryptedApiKey: string;
}

export interface ResolvedModelProfile extends ModelProfile {
  readonly apiKey: string;
}

export interface SecretCodec {
  encrypt(value: string): Promise<string>;
  decrypt(value: string): Promise<string>;
}

export class ModelProfileRepository {
  private writes: Promise<unknown> = Promise.resolve();
  private snapshot: Promise<StoredModelProfile[]> | undefined;
  constructor(
    private readonly path: string,
    private readonly secrets: SecretCodec,
  ) {}

  flush(): Promise<unknown> {
    return this.writes;
  }

  async list(): Promise<readonly ModelProfile[]> {
    return (await this.read()).map(toPublicProfile);
  }

  async save(input: SaveModelProfileInput): Promise<ModelProfile> {
    return this.mutate(async () => {
      const profiles = await this.read();
      const existing = input.id
        ? profiles.find((profile) => profile.id === input.id)
        : undefined;
      if (input.id && !existing)
        throw new Error("API 配置不存在，无法保存已删除的配置");
      const id = existing?.id ?? randomUUID();
      const apiKey = input.apiKey?.trim();
      const purpose = input.purpose ?? existing?.purpose ?? "chat";
      const models = uniqueModelIds(input.models);
      const manualModels = uniqueModelIds([
        ...(input.manualModels ??
          existing?.manualModels ??
          (purpose === "embedding" ? existing?.models : []) ??
          []),
        ...(purpose === "embedding" ? models : []),
      ]);
      if (
        existing?.encryptedApiKey &&
        existing.baseUrl !== input.baseUrl.trim().replace(/\/+$/, "") &&
        !apiKey
      )
        throw new Error(
          "更改服务地址后请重新填写密钥 / Re-enter the key after changing the endpoint",
        );
      const runtimeProvider =
        input.runtimeProvider === undefined
          ? existing?.runtimeProvider
          : input.runtimeProvider;
      const stored: StoredModelProfile = {
        ...(runtimeProvider ? { runtimeProvider } : {}),
        purpose,
        providerId: input.providerId ?? "custom",
        headers: input.headers ?? {},
        modelConfigurations: input.modelConfigurations ?? {},
        modelBudgets: input.modelBudgets ?? existing?.modelBudgets ?? {},
        contextInputBudget:
          input.contextInputBudget ?? existing?.contextInputBudget ?? 48000,
        promptCaching: input.promptCaching ?? existing?.promptCaching ?? false,
        enabled: input.enabled ?? existing?.enabled ?? true,
        id,
        name: input.name.trim(),
        protocol: input.protocol,
        baseUrl: input.baseUrl.trim().replace(/\/+$/, ""),
        defaultModel: input.models[0]?.trim() ?? "",
        availableModels:
          purpose === "embedding"
            ? manualModels
            : uniqueModelIds([
                ...(input.availableModels ?? []),
                ...manualModels,
                ...models,
              ]),
        manualModels,
        models,
        encryptedApiKey:
          apiKey === undefined || apiKey === ""
            ? (existing?.encryptedApiKey ?? "")
            : await this.secrets.encrypt(apiKey),
        updatedAt: new Date().toISOString(),
      };
      validateProfile(stored);
      await this.persist(
        existing
          ? profiles.map((profile) => (profile.id === id ? stored : profile))
          : [...profiles, stored],
      );
      return toPublicProfile(stored);
    });
  }

  setEnabled(id: string, enabled: boolean): Promise<ModelProfile> {
    return this.mutate(async () => {
      const profiles = await this.read();
      const current = requireProfile(profiles, id);
      const updated = {
        ...current,
        enabled,
        updatedAt: new Date().toISOString(),
      };
      await this.persist(
        profiles.map((item) => (item.id === id ? updated : item)),
      );
      return toPublicProfile(updated);
    });
  }

  rename(id: string, name: string): Promise<ModelProfile> {
    return this.mutate(async () => {
      const profiles = await this.read();
      const updated = {
        ...requireProfile(profiles, id),
        name: name.trim(),
        updatedAt: new Date().toISOString(),
      };
      validateProfile(updated);
      await this.persist(
        profiles.map((item) => (item.id === id ? updated : item)),
      );
      return toPublicProfile(updated);
    });
  }

  delete(id: string): Promise<void> {
    return this.mutate(async () => {
      const profiles = await this.read();
      requireProfile(profiles, id);
      await this.persist(profiles.filter((item) => item.id !== id));
    });
  }

  duplicate(id: string, name: string): Promise<ModelProfile> {
    return this.mutate(async () => {
      const profiles = await this.read();
      const original = requireProfile(profiles, id);
      // Copy the encrypted secret without round-tripping it through the renderer.
      const copy = {
        ...original,
        id: randomUUID(),
        name: name.trim(),
        enabled: false,
        updatedAt: new Date().toISOString(),
      };
      validateProfile(copy);
      await this.persist([...profiles, copy]);
      return toPublicProfile(copy);
    });
  }

  private mutate<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.writes.then(operation);
    this.writes = result.catch(() => undefined);
    return result;
  }

  async resolve(id: string): Promise<ResolvedModelProfile> {
    const profile = (await this.read()).find(
      (candidate) => candidate.id === id,
    );
    if (!profile) throw new Error("模型配置不存在");
    return {
      ...toPublicProfile(profile),
      apiKey: profile.encryptedApiKey
        ? await this.secrets.decrypt(profile.encryptedApiKey)
        : "",
    };
  }

  private async persist(profiles: StoredModelProfile[]): Promise<void> {
    await writeJson(this.path, profiles);
    this.snapshot = Promise.resolve(structuredClone(profiles));
  }

  private async read(): Promise<StoredModelProfile[]> {
    this.snapshot ??= readJson<StoredModelProfile[]>(this.path, []).catch(
      (error) => {
        this.snapshot = undefined;
        throw error;
      },
    );
    return structuredClone(await this.snapshot);
  }
}

function uniqueModelIds(models: readonly string[]): string[] {
  return [...new Set(models.map((model) => model.trim()).filter(Boolean))];
}

function toPublicProfile(profile: StoredModelProfile): ModelProfile {
  const { encryptedApiKey, ...publicProfile } = profile;
  return {
    ...publicProfile,
    hasApiKey: Boolean(encryptedApiKey),
  };
}

function requireProfile(
  profiles: readonly StoredModelProfile[],
  id: string,
): StoredModelProfile {
  const profile = profiles.find((item) => item.id === id);
  if (!profile) throw new Error("API 配置不存在");
  return profile;
}

function validateProfile(profile: StoredModelProfile): void {
  if (
    profile.purpose !== undefined &&
    !["chat", "embedding"].includes(profile.purpose)
  )
    throw new Error("Invalid model purpose");
  if (profile.purpose === "embedding" && profile.protocol !== "openai-chat")
    throw new Error("向量服务需要兼容 OpenAI 的接口");
  validateModelHeaders(profile.headers);
  for (const [model, config] of Object.entries(
    profile.modelConfigurations ?? {},
  )) {
    for (const endpoint of Object.values(config.protocolEndpoints ?? {})) {
      const url = new URL(endpoint.baseUrl);
      if (
        url.origin !== new URL(profile.baseUrl).origin ||
        url.username ||
        url.password
      )
        throw new Error("Use an endpoint on the selected provider's origin.");
    }
    if (
      !profile.models.includes(model) &&
      !profile.availableModels?.includes(model)
    )
      throw new Error("Model configuration must belong to an available model");
    if (
      config.supportsImages !== undefined &&
      typeof config.supportsImages !== "boolean"
    )
      throw new Error("Invalid image capability override");
    if (
      config.reasoningEfforts &&
      (!config.reasoningEfforts.length ||
        config.reasoningEfforts.some((e) => !REASONING_EFFORTS.includes(e)))
    )
      throw new Error("Invalid reasoning levels");
    if (
      config.defaultReasoningEffort &&
      !(config.reasoningEfforts ?? REASONING_EFFORTS).includes(
        config.defaultReasoningEffort,
      )
    )
      throw new Error("Default reasoning must be an enabled level");
  }
  for (const [model, budget] of Object.entries(profile.modelBudgets ?? {})) {
    if (!model.trim() || model.length > 200 || !budget)
      throw new Error("Invalid model runtime budget");
    validateModelBudget(budget);
  }
  if (
    profile.contextInputBudget !== undefined &&
    (!Number.isSafeInteger(profile.contextInputBudget) ||
      profile.contextInputBudget < 16000 ||
      profile.contextInputBudget > 2000000)
  )
    throw new Error("Invalid context input budget");
  if (
    profile.promptCaching !== undefined &&
    typeof profile.promptCaching !== "boolean"
  )
    throw new Error("Invalid prompt caching option");
  if (!profile.name) throw new Error("配置名称不能为空");
  if (!/^https?:\/\//.test(profile.baseUrl))
    throw new Error("Base URL 必须使用 HTTP 或 HTTPS");
}
