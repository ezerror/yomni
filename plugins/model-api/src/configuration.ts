import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import { z } from "zod";
import type {
  PluginContext,
  ServiceCallContext,
} from "@yomni/contracts/plugin";
import type {
  ResolvedModelCredentials,
  ModelCatalogSnapshot,
} from "@yomni/contracts/model-profiles";
import type {
  ModelEndpointRequest,
  ModelEndpointTestRequest,
  ModelEndpointTestResult,
} from "@yomni/contracts/model-endpoint";
import { completionEndpoint, modelsEndpoint, headers } from "./endpoint";
import { modelSupportsPurpose } from "./model-purpose";
import { MODEL_PROVIDER_PRESETS } from "@yomni/model-catalog";
import type { ApiBackgroundTransport } from "./background-transport";
import { probeModelRoute } from "./route-probe";

const id = z.string().trim().min(1).max(200);
const request = z
  .object({
    purpose: z.enum(["chat", "embedding"]).optional(),
    profileId: id.optional(),
    protocol: z.enum(["openai-chat", "anthropic-messages", "openai-responses"]),
    baseUrl: z
      .string()
      .url()
      .max(4096)
      .refine((value) => /^https?:\/\//.test(value)),
    apiKey: z.string().max(64000).optional(),
    headers: z.record(z.string().max(2000)).optional(),
    seedModels: z.array(id).max(2000),
    runtimeProvider: z.object({ owner: id, id }).strict().optional(),
    catalogModels: z
      .array(z.object({ id, output: z.array(z.string()) }).strict())
      .optional(),
  })
  .strict();
const comparable = (base: string) =>
  base
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/(chat\/completions|messages|responses)$/i, "");
async function endpoint(
  host: PluginContext,
  input: ModelEndpointRequest,
  context: ServiceCallContext,
) {
  context.signal.throwIfAborted();
  if (
    input.runtimeProvider &&
    (input.runtimeProvider.owner !== host.pluginId ||
      input.runtimeProvider.id !== "api")
  )
    throw new Error("Configuration belongs to another model provider");
  const stored = input.profileId
    ? ((await host.services!.credentials!.call(
        "resolve",
        { id: input.profileId, purpose: "configuration" },
        { signal: context.signal },
      )) as ResolvedModelCredentials)
    : undefined;
  if (
    stored?.profile.runtimeProvider &&
    (stored.profile.runtimeProvider.owner !== host.pluginId ||
      stored.profile.runtimeProvider.id !== "api")
  )
    throw new Error("Configuration belongs to another model provider");
  const same =
    stored && comparable(stored.profile.baseUrl) === comparable(input.baseUrl);
  const apiKey = input.apiKey?.trim() || (same ? stored.apiKey : "") || "";
  const custom = headers(
    input.headers ?? (same ? stored.profile.headers : undefined),
  );
  return {
    ...input,
    apiKey,
    customHeaders: custom,
    storedProfile: same ? stored?.profile : undefined,
    headers: {
      ...custom,
      ...(input.protocol === "anthropic-messages"
        ? { "x-api-key": apiKey, "anthropic-version": "2023-06-01" }
        : apiKey
          ? { Authorization: `Bearer ${apiKey}` }
          : {}),
    },
  };
}
export async function discover(
  host: PluginContext,
  raw: unknown,
  context: ServiceCallContext,
): Promise<readonly string[]> {
  assertServiceCallPermissions(context, ["yomni.models.write"]);
  const input = request.parse(raw) as ModelEndpointRequest;
  const config = await endpoint(host, input, context);
  const response = await fetch(
    modelsEndpoint(config.baseUrl, config.protocol),
    {
      signal: AbortSignal.any([
        host.signal,
        context.signal,
        AbortSignal.timeout(20_000),
      ]),
      redirect: "error",
      headers: config.headers,
    },
  );
  if (!response.ok)
    throw new Error(`Model discovery failed (HTTP ${response.status})`);
  const body = (await response.json()) as { data?: unknown[] };
  if (!Array.isArray(body.data)) throw new Error("Invalid model list response");
  let catalog = input.catalogModels;
  if (!catalog && host.services?.catalog) {
    try {
      const snapshot = (await host.services.catalog.call(
        "list",
        {},
        { signal: context.signal },
      )) as ModelCatalogSnapshot;
      const known = MODEL_PROVIDER_PRESETS.find(
        (provider) =>
          comparable(provider.baseUrl) === comparable(input.baseUrl),
      );
      catalog = snapshot.models.filter((model) =>
        model.baseUrl
          ? comparable(model.baseUrl) === comparable(input.baseUrl)
          : known?.id === model.providerId,
      );
    } catch {
      context.signal.throwIfAborted();
      host.signal.throwIfAborted();
    }
  }
  const ids = body.data.flatMap((value) => {
    if (!value || typeof value !== "object") return [];
    const candidate = value as { id?: unknown };
    const id = typeof candidate.id === "string" ? candidate.id.trim() : "";
    return id &&
      modelSupportsPurpose(
        id,
        config.purpose ?? "chat",
        value,
        catalog?.find((model) => model.id === id),
      )
      ? [id]
      : [];
  });
  return [
    ...new Set(
      [...input.seedModels, ...ids].map((id) => id.trim()).filter(Boolean),
    ),
  ];
}
export async function test(
  host: PluginContext,
  raw: unknown,
  context: ServiceCallContext,
  background?: ApiBackgroundTransport,
): Promise<ModelEndpointTestResult> {
  assertServiceCallPermissions(context, ["yomni.models.write"]);
  const input = request
    .extend({
      model: id,
      harnessRoute: z
        .object({
          protocol: z.enum([
            "model-adapter",
            "openai-responses",
            "anthropic-messages",
          ]),
          endpoint: z
            .object({
              baseUrl: z.string().url().max(4096),
              model: id.optional(),
            })
            .strict()
            .nullable()
            .optional(),
        })
        .strict()
        .optional(),
    })
    .parse(raw) as ModelEndpointTestRequest;
  const config = await endpoint(host, input, context);
  const started = Date.now();
  const embedding = config.purpose === "embedding";
  if (input.harnessRoute && !embedding && background) {
    const { endpoint: override, protocol } = input.harnessRoute;
    const modelConfigurations = {
      ...config.storedProfile?.modelConfigurations,
    };
    if (protocol !== "model-adapter" && override !== undefined) {
      const configuration = modelConfigurations[input.model];
      const endpoints = { ...configuration?.protocolEndpoints };
      if (override) endpoints[protocol] = override;
      else delete endpoints[protocol];
      modelConfigurations[input.model] = {
        ...configuration,
        protocolEndpoints: endpoints,
      };
    }
    const routeCheck = await probeModelRoute(
      background,
      {
        id: input.profileId ?? "draft",
        protocol: config.protocol,
        baseUrl: config.baseUrl,
        apiKey: config.apiKey,
        headers: config.customHeaders,
        modelConfigurations,
      },
      input.model,
      input.harnessRoute,
      AbortSignal.any([
        host.signal,
        context.signal,
        AbortSignal.timeout(90_000),
      ]),
    );
    return {
      model: input.model,
      checkedAt: new Date().toISOString(),
      elapsedMs: Date.now() - started,
      routeCheck,
    };
  }
  if (embedding && config.protocol !== "openai-chat")
    throw new Error("Embedding tests require an OpenAI-compatible endpoint");
  const response = await fetch(
    embedding
      ? `${comparable(config.baseUrl)}/embeddings`
      : completionEndpoint(config.baseUrl, config.protocol),
    {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.any([
        host.signal,
        context.signal,
        AbortSignal.timeout(30_000),
      ]),
      headers: { ...config.headers, "Content-Type": "application/json" },
      body: JSON.stringify(
        embedding
          ? { model: input.model, input: ["Yomni model test"] }
          : config.protocol === "openai-responses"
            ? {
                model: input.model,
                input: "Reply OK.",
                max_output_tokens: 32,
                stream: false,
              }
            : {
                model: input.model,
                messages: [{ role: "user", content: "Reply OK." }],
                max_tokens: 32,
                stream: false,
              },
      ),
    },
  );
  if (!response.ok)
    throw new Error(`Model test failed (HTTP ${response.status})`);
  const body = (await response.json()) as {
    error?: unknown;
    data?: { embedding?: unknown }[];
    choices?: unknown[];
    output?: unknown[];
    content?: unknown[];
  };
  if (embedding) {
    const vector = body.data?.[0]?.embedding;
    if (
      !Array.isArray(vector) ||
      !vector.length ||
      vector.some(
        (value) => typeof value !== "number" || !Number.isFinite(value),
      )
    )
      throw new Error("Invalid embedding response");
  } else if (
    body.error ||
    !(config.protocol === "anthropic-messages"
      ? body.content?.length
      : config.protocol === "openai-responses"
        ? body.output?.length
        : body.choices?.length)
  )
    throw new Error("Invalid model inference response");
  return {
    model: input.model,
    checkedAt: new Date().toISOString(),
    elapsedMs: Date.now() - started,
  };
}
