import { assertServiceCallPermissions } from "@anypal/plugin-sdk";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { modelDefaultEffort, modelEfforts } from "@anypal/model-catalog";
import type {
  PluginContext,
  ServiceCallContext,
  ServiceCallScope,
} from "@anypal/contracts/plugin";
import type {
  ModelProfile,
  ModelProviderReference,
  ResolvedModelSelection,
} from "@anypal/contracts/model-profiles";
import type {
  ModelInferenceEvent,
  ModelInferenceRequest,
} from "@anypal/contracts/model-inference";
import type {
  PluginBackgroundModel,
  PluginTextModel,
  PluginTextCompletionResult,
} from "@anypal/contracts/background-models";
import type { LocalEmbeddingModel } from "@anypal/contracts/local-embeddings";
import type {
  ModelWorkerTransportLease,
  ResolvedModelTransport,
} from "@anypal/contracts/model-background-transport";

const completionRequest = z
  .object({
    modelId: z.string().min(1),
    prompt: z.string().trim().min(1),
    system: z.string().optional(),
    maxOutputTokens: z.number().int().positive().safe().optional(),
    reasoningEffort: z
      .enum([
        "none",
        "minimal",
        "low",
        "medium",
        "high",
        "xhigh",
        "max",
        "default",
      ])
      .optional(),
    responseFormat: z.enum(["text", "json"]).optional(),
    extraBody: z.record(z.unknown()).optional(),
    timeoutMs: z.number().int().positive().max(2147483647).optional(),
  })
  .strict();
const embedRequest = z
  .object({
    modelId: z.string().min(1),
    texts: z
      .array(z.string().trim().min(1).max(32000))
      .min(1)
      .max(64)
      .refine(
        (items) => items.reduce((n, item) => n + item.length, 0) <= 200000,
      ),
  })
  .strict();
const reservedParameters = new Set([
  "model",
  "messages",
  "tools",
  "functions",
  "tool_choice",
  "function_call",
  "parallel_tool_calls",
  "stream",
  "max_tokens",
  "max_completion_tokens",
  "reasoning_effort",
]);
const textAvailable = (profile: ModelProfile) =>
  profile.enabled &&
  profile.purpose !== "embedding" &&
  profile.connection?.kind !== "agent";
const extraBodySupported = (profile: ModelProfile) =>
  profile.protocol === "openai-chat" &&
  (!profile.connection || profile.connection.kind === "api");
interface Choice {
  readonly value: PluginBackgroundModel;
  readonly model: string;
  readonly profile: ModelProfile;
}
const scope = (
  context: ServiceCallContext,
  signal = context.signal,
): ServiceCallScope => ({
  ...(context.projectId ? { projectId: context.projectId } : {}),
  ...(context.sessionId ? { sessionId: context.sessionId } : {}),
  signal,
});
/** Tool-free background inference, composed exclusively through declared public services. */
export class BackgroundModels {
  private readonly leases = new Set<ModelWorkerTransportLease>();
  constructor(private readonly host: PluginContext) {}
  private async profiles(
    context: ServiceCallContext,
  ): Promise<readonly ModelProfile[]> {
    return this.host.services!.profiles!.call(
      "list",
      {},
      scope(context),
    ) as Promise<readonly ModelProfile[]>;
  }
  private choices(profiles: readonly ModelProfile[]): Choice[] {
    return profiles.flatMap((profile) =>
      profile.models.map((model) => ({
        value: {
          id: `${profile.id}/${model}`,
          label:
            profile.modelConfigurations?.[model]?.alias ||
            profile.modelCatalog?.[model]?.name ||
            model,
          provider: profile.name,
        },
        profile,
        model,
      })),
    );
  }
  async listTextModels(
    context: ServiceCallContext,
  ): Promise<readonly PluginTextModel[]> {
    return this.choices((await this.profiles(context)).filter(textAvailable))
      .filter(({ profile, model }) => modelEfforts(profile, model).length > 0)
      .map(({ value, profile, model }) => ({
        ...value,
        reasoningEfforts: [...modelEfforts(profile, model)],
        defaultReasoningEffort: modelDefaultEffort(profile, model),
        supportsExtraBody: extraBodySupported(profile),
      }));
  }
  private async transport(
    choice: Choice,
    context: ServiceCallContext,
  ): Promise<ResolvedModelTransport> {
    return this.host.services!.selection!.call(
      "resolveTransport",
      { profileId: choice.profile.id, model: choice.model },
      scope(context),
    ) as Promise<ResolvedModelTransport>;
  }
  private async select(
    alias: string,
    provider: ModelProviderReference,
    ref: ModelProviderReference["service"] | undefined,
    context: ServiceCallContext,
  ) {
    if (!ref)
      throw new Error(
        "The selected model provider does not offer this transport",
      );
    if (!this.host.selectService)
      throw new Error("Model service selection is unavailable");
    return this.host.selectService(
      alias,
      { provider: provider.owner, service: ref.id },
      scope(context),
    );
  }
  async list(
    context: ServiceCallContext,
  ): Promise<readonly PluginBackgroundModel[]> {
    const choices = this.choices(
      (await this.profiles(context)).filter(textAvailable),
    );
    const found = await Promise.all(
      choices.map(async (choice) => {
        try {
          return (await this.transport(choice, context)).provider
            .workerTransport
            ? choice.value
            : undefined;
        } catch {
          context.signal.throwIfAborted();
          return undefined;
        }
      }),
    );
    return found.filter((item): item is PluginBackgroundModel => !!item);
  }
  private async local(
    context: ServiceCallContext,
  ): Promise<readonly LocalEmbeddingModel[]> {
    const catalog = this.host.services?.localCatalog;
    if (!catalog) return [];
    return catalog.call("list", {}, scope(context)) as Promise<
      readonly LocalEmbeddingModel[]
    >;
  }
  async listEmbeddings(
    context: ServiceCallContext,
  ): Promise<readonly PluginBackgroundModel[]> {
    const local = (await this.local(context))
      .filter((item) => item.enabled)
      .map((item) => ({
        id: JSON.stringify(["local", item.id]),
        label: item.label,
        provider: "ONNX (Local)",
      }));
    const choices = this.choices(
      (await this.profiles(context)).filter(
        (profile) => profile.enabled && profile.purpose === "embedding",
      ),
    );
    const api = await Promise.all(
      choices.map(async (choice) => {
        try {
          return (await this.transport(choice, context)).provider.embeddings
            ? choice.value
            : undefined;
        } catch {
          context.signal.throwIfAborted();
          return undefined;
        }
      }),
    );
    return [
      ...local,
      ...api.filter((item): item is PluginBackgroundModel => !!item),
    ];
  }
  async complete(
    raw: unknown,
    context: ServiceCallContext,
  ): Promise<PluginTextCompletionResult> {
    assertServiceCallPermissions(context, ["pal.models.generate"]);
    const request = completionRequest.parse(raw);
    if (Buffer.byteLength(JSON.stringify(request)) > 8 * 1024 * 1024)
      throw new Error("Background text model request exceeds its size limit");
    if (
      Object.keys(request.extraBody ?? {}).some((key) =>
        reservedParameters.has(key),
      )
    )
      throw new Error(
        "Use the background request fields for model, messages, tools, output limits and reasoning",
      );
    const choice = this.choices(
      (await this.profiles(context)).filter(textAvailable),
    ).find((item) => item.value.id === request.modelId);
    if (!choice) throw new Error("Choose an enabled background text model");
    const reasoningEffort =
      request.reasoningEffort ??
      modelDefaultEffort(choice.profile, choice.model);
    if (!modelEfforts(choice.profile, choice.model).includes(reasoningEffort))
      throw new Error("Choose a reasoning level enabled for this model");
    if (
      Object.keys(request.extraBody ?? {}).length &&
      !extraBodySupported(choice.profile)
    )
      throw new Error(
        "Custom background parameters require an OpenAI-compatible API model",
      );
    const signal = AbortSignal.any([
      this.host.signal,
      context.signal,
      AbortSignal.timeout(request.timeoutMs ?? 600000),
    ]);
    const selection = {
      profileId: choice.profile.id,
      model: choice.model,
      reasoningEffort,
    };
    const selected = (await this.host.services!.selection!.call(
      "resolve",
      selection,
      scope(context, signal),
    )) as ResolvedModelSelection;
    const handle = await this.select(
      "inference",
      selected.provider,
      selected.provider.service,
      { ...context, signal },
    );
    const system = [
      request.system,
      request.responseFormat === "json"
        ? "Return only valid JSON matching the requested schema."
        : "",
    ]
      .filter(Boolean)
      .join("\n");
    const message = (role: "system" | "user", content: string) => ({
      id: randomUUID(),
      createdAt: new Date().toISOString(),
      role,
      content,
    });
    const input: ModelInferenceRequest = {
      ...selection,
      requestId: randomUUID(),
      tools: [],
      messages: [
        ...(system ? [message("system", system)] : []),
        message("user", request.prompt),
      ],
      ...(request.maxOutputTokens === undefined
        ? {}
        : { maxOutputTokens: request.maxOutputTokens }),
      ...(request.extraBody ? { extraBody: request.extraBody } : {}),
    };
    let text = "";
    let usage: PluginTextCompletionResult["usage"];
    for await (const rawEvent of handle.stream(
      "generate",
      input,
      scope(context, signal),
    )) {
      signal.throwIfAborted();
      const event = rawEvent as ModelInferenceEvent;
      if (event.type === "error") throw new Error(event.error.message);
      if (event.type === "text-delta") text += event.text;
      if (event.type === "completed" && event.usage) usage = { ...event.usage };
    }
    signal.throwIfAborted();
    if (!text.trim())
      throw new Error(
        "The background text model returned no text; choose another model and retry",
      );
    return { text, ...(usage ? { usage } : {}) };
  }
  async embed(raw: unknown, context: ServiceCallContext) {
    assertServiceCallPermissions(context, ["pal.models.generate"]);
    const input = embedRequest.parse(raw);
    const local = (await this.local(context)).find(
      (item) =>
        item.enabled && JSON.stringify(["local", item.id]) === input.modelId,
    );
    if (local) {
      const handle = this.host.services?.localInference;
      if (!handle)
        throw new Error("Enable the local embedding inference service");
      return handle.call(
        "embed",
        { model: local.id, texts: input.texts },
        scope(context),
      );
    }
    const choice = this.choices(
      (await this.profiles(context)).filter(
        (profile) => profile.enabled && profile.purpose === "embedding",
      ),
    ).find((item) => item.value.id === input.modelId);
    if (!choice) throw new Error("Enable an embedding model in model settings");
    const selected = await this.transport(choice, context);
    const handle = await this.select(
      "embeddings",
      selected.provider,
      selected.provider.embeddings,
      context,
    );
    return handle.call(
      "embed",
      { profileId: choice.profile.id, model: choice.model, texts: input.texts },
      scope(context),
    );
  }
  async lease(
    raw: unknown,
    context: ServiceCallContext,
  ): Promise<ModelWorkerTransportLease> {
    assertServiceCallPermissions(context, ["pal.models.generate"]);
    const input = z
      .object({ modelId: z.string().min(1) })
      .strict()
      .parse(raw);
    if (!context.ownerSignal)
      throw new Error(
        "Background worker leases require a calling plugin activation",
      );
    const choice = this.choices(
      (await this.profiles(context)).filter(textAvailable),
    ).find((item) => item.value.id === input.modelId);
    if (!choice) throw new Error("Choose an enabled background worker model");
    const selected = await this.transport(choice, context);
    const handle = await this.select(
      "workerTransport",
      selected.provider,
      selected.provider.workerTransport,
      context,
    );
    const lifetime = AbortSignal.any([
      this.host.signal,
      context.ownerSignal,
      ...(context.authorizationSignal ? [context.authorizationSignal] : []),
    ]);
    const lease = (await handle.call(
      "lease",
      { profileId: choice.profile.id, model: choice.model, lifetime },
      scope(context),
    )) as ModelWorkerTransportLease;
    if (lifetime.aborted || context.signal.aborted) {
      await lease.release();
      (context.signal.aborted ? context.signal : lifetime).throwIfAborted();
    }
    this.leases.add(lease);
    const release = () => this.leases.delete(lease);
    lease.signal.addEventListener("abort", release, { once: true });
    if (lease.signal.aborted) release();
    return lease;
  }
  async close(): Promise<void> {
    await Promise.allSettled([...this.leases].map((lease) => lease.release()));
    this.leases.clear();
  }
}
