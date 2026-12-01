import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import { z } from "zod";
import type {
  PluginContext,
  ServiceCallContext,
} from "@yomni/contracts/plugin";
import type {
  ModelProtocol,
  ReasoningEffort,
  ResolvedModelCredentials,
} from "@yomni/contracts/model-profiles";
import {
  MODEL_EMBEDDINGS_CONTRACT,
  MODEL_WORKER_TRANSPORT_CONTRACT,
  type ModelWorkerTransportLease,
  type ResolvedModelTransport,
} from "@yomni/contracts/model-background-transport";
import { completionEndpoint, headers as customHeaders } from "./endpoint";
import {
  WorkerEndpoints,
  workerRequest,
} from "@yomni/model-transport/worker-endpoint";
import { createApiModelAdapter } from "./pi-api-adapter";
import { resolveModelBudget } from "./runtime-budget";
import { assertModelEndpointAvailable } from "@yomni/model-catalog";

const target = z.object({
  profileId: z.string().min(1),
  model: z.string().min(1),
});
const texts = z
  .array(z.string().trim().min(1).max(32000))
  .min(1)
  .max(64)
  .refine((items) => items.reduce((n, item) => n + item.length, 0) <= 200000);
const embeddingRequest = target.extend({ texts }).strict();
export type GatewayProfile = Pick<
  ResolvedModelCredentials["profile"],
  | "id"
  | "protocol"
  | "baseUrl"
  | "headers"
  | "providerId"
  | "modelBudgets"
  | "modelCatalog"
  | "modelConfigurations"
> & { apiKey: string };

/** All credentials and loopback HTTP resources belong to this provider activation. */
export class ApiBackgroundTransport {
  private readonly endpoints = new WorkerEndpoints();
  constructor(private readonly host: PluginContext) {}

  private async profile(
    profileId: string,
    model: string,
    embedding: boolean,
    signal: AbortSignal,
  ) {
    const selected = (await this.host.services!.selection!.call(
      "resolveTransport",
      {
        profileId,
        model,
      },
      { signal },
    )) as ResolvedModelTransport;
    const offered = embedding
      ? selected.provider.embeddings
      : selected.provider.workerTransport;
    const contract = embedding
      ? MODEL_EMBEDDINGS_CONTRACT
      : MODEL_WORKER_TRANSPORT_CONTRACT;
    if (
      selected.provider.owner !== this.host.pluginId ||
      selected.provider.id !== "api" ||
      offered?.id !==
        `${this.host.pluginId}.${embedding ? "embeddings" : "worker-transport"}` ||
      offered.contract !== contract.contract ||
      offered.apiVersion !== contract.apiVersion ||
      (offered.transport ?? "clone") !==
        ("transport" in contract ? contract.transport : "clone")
    )
      throw new Error(
        "The selected profile belongs to a different model transport provider",
      );
    const profile = selected.profile;
    if (
      !profile.enabled ||
      !profile.models.includes(model) ||
      (embedding && profile.protocol !== "openai-chat") ||
      (profile.connection && profile.connection.kind !== "api") ||
      (embedding
        ? profile.purpose !== "embedding"
        : profile.purpose === "embedding")
    )
      throw new Error("Choose an enabled API model with the required purpose");
    const credentials = (await this.host.services!.credentials!.call(
      "resolve",
      { id: profileId },
      { signal },
    )) as ResolvedModelCredentials;
    signal.throwIfAborted();
    if (
      credentials.profile.id !== profile.id ||
      credentials.profile.updatedAt !== profile.updatedAt
    )
      throw new Error(
        "Model profile changed; retry with its current configuration",
      );
    return { ...profile, apiKey: credentials.apiKey };
  }
  async embed(
    raw: unknown,
    context: ServiceCallContext,
  ): Promise<readonly (readonly number[])[]> {
    assertServiceCallPermissions(context, ["yomni.models.generate"]);
    const input = embeddingRequest.parse(raw);
    const signal = AbortSignal.any([
      this.host.signal,
      context.signal,
      AbortSignal.timeout(120000),
    ]);
    const profile = await this.profile(
      input.profileId,
      input.model,
      true,
      signal,
    );
    const headers = new Headers(customHeaders(profile.headers));
    headers.set("content-type", "application/json");
    if (profile.apiKey)
      headers.set("authorization", `Bearer ${profile.apiKey}`);
    const base = profile.baseUrl
      .replace(/\/+$/, "")
      .replace(/\/chat\/completions$/i, "");
    const response = await fetch(`${base}/embeddings`, {
      method: "POST",
      headers,
      body: JSON.stringify({ model: input.model, input: input.texts }),
      signal,
    });
    if (!response.ok)
      throw new Error(
        "Embedding request failed; check the selected model connection",
      );
    const result: unknown = await response.json();
    const rows = z
      .object({
        data: z.array(
          z
            .object({
              index: z.number().int().min(0),
              embedding: z.array(z.number().finite()).min(1).max(65536),
            })
            .passthrough(),
        ),
      })
      .passthrough()
      .parse(result).data;
    if (rows.length !== input.texts.length)
      throw new Error(
        "Embedding provider returned an invalid number of vectors",
      );
    const vectors: number[][] = new Array(input.texts.length);
    for (const row of rows) {
      if (row.index >= vectors.length || vectors[row.index])
        throw new Error("Embedding provider returned invalid vector indices");
      vectors[row.index] = row.embedding;
    }
    if (vectors.some((row) => !row || row.length !== vectors[0]!.length))
      throw new Error(
        "Embedding provider returned inconsistent vector dimensions",
      );
    signal.throwIfAborted();
    return vectors;
  }
  async lease(
    raw: unknown,
    context: ServiceCallContext,
  ): Promise<ModelWorkerTransportLease> {
    assertServiceCallPermissions(context, ["yomni.models.generate"]);
    const input = workerRequest.parse(raw);
    if (!context.ownerSignal)
      throw new Error("Worker leases require a calling plugin activation");
    const profileLifetime = new AbortController();
    const lifetime = AbortSignal.any([
      this.host.signal,
      context.ownerSignal,
      ...(context.authorizationSignal ? [context.authorizationSignal] : []),
      ...(input.lifetime ? [input.lifetime] : []),
      profileLifetime.signal,
    ]);
    const establishing = AbortSignal.any([lifetime, context.signal]);
    establishing.throwIfAborted();
    const profile = await this.profile(
      input.profileId,
      input.model,
      false,
      establishing,
    );
    const lease = await this.openEndpoint(
      profile,
      input,
      lifetime,
      context.signal,
    );
    const profiles = this.host.services?.profiles;
    if (profiles) {
      const watch = async () => {
        const events = profiles.subscribe("changed", { signal: lease.signal });
        const nextChange = () =>
          events.next().catch((error: unknown) => {
            profileLifetime.abort(error);
            return { done: true };
          });
        try {
          // Start observing before checking again so a change during setup is not missed.
          let next = nextChange();
          for (;;) {
            const latest = await this.profile(
              input.profileId,
              input.model,
              false,
              lease.signal,
            );
            if (
              latest.updatedAt !== profile.updatedAt ||
              latest.apiKey !== profile.apiKey
            )
              throw new Error("The selected model connection changed");
            if ((await next).done) break;
            next = nextChange();
          }
        } catch (error) {
          profileLifetime.abort(error);
        } finally {
          await events.return?.();
        }
      };
      void watch().then(
        () => profileLifetime.abort(),
        (error: unknown) => profileLifetime.abort(error),
      );
    }
    return lease;
  }
  /** Internal provider operation shared by runtime leases and the settings probe. */
  async openEndpoint(
    profile: GatewayProfile,
    input: Pick<
      z.infer<typeof workerRequest>,
      "model" | "protocol" | "reasoningEffort"
    >,
    owner: AbortSignal,
    setup: AbortSignal,
  ): Promise<ModelWorkerTransportLease> {
    if (!input.protocol && profile.protocol !== "openai-chat")
      throw new Error("This worker requires a Chat Completions endpoint");
    const preferred =
      input.protocol && input.protocol !== profile.protocol
        ? profile.modelConfigurations?.[input.model]?.protocolEndpoints?.[
            input.protocol
          ]
        : undefined;
    if (
      preferred &&
      new URL(preferred.baseUrl).origin !== new URL(profile.baseUrl).origin
    )
      throw new Error(
        "Alternate model endpoints must use the connection origin",
      );
    const upstream =
      preferred && input.protocol
        ? { ...profile, protocol: input.protocol, baseUrl: preferred.baseUrl }
        : profile;
    const wireModel = preferred?.model || input.model;
    assertModelEndpointAvailable(upstream.protocol, upstream.baseUrl, wireModel);
    const configured = customHeaders(upstream.headers);
    const connection = { ...input, profileId: profile.id, model: wireModel };
    if (input.protocol && input.protocol !== upstream.protocol) {
      const budget = resolveModelBudget(upstream, input.model);
      const facts = upstream.modelCatalog?.[input.model];
      return this.endpoints.open(
        connection,
        {
          upstreamProtocol: upstream.protocol,
          maxOutputTokens: budget.maxOutputTokens,
          adapter: async ({ reasoningEffort, extraBody, maxOutputTokens }) =>
            createApiModelAdapter({
              protocol: upstream.protocol,
              model: wireModel,
              baseUrl: upstream.baseUrl,
              apiKey: upstream.apiKey,
              headers: configured,
              reasoningEffort,
              ...(extraBody ? { extraBody } : {}),
              ...(upstream.providerId
                ? { providerId: upstream.providerId }
                : {}),
              ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
              ...(facts?.contextWindow
                ? { contextWindow: facts.contextWindow }
                : {}),
              ...(facts?.reasoning === undefined
                ? {}
                : { reasoningSupported: facts.reasoning }),
            }),
        },
        owner,
        setup,
      );
    }
    return this.endpoints.open(
      connection,
      {
        countTokens: input.protocol === "anthropic-messages",
        send: (body, incoming, countTokens, signal) => {
          const headers = new Headers(configured);
          headers.set("content-type", "application/json");
          if (upstream.protocol === "anthropic-messages") {
            headers.set(
              "anthropic-version",
              String(incoming["anthropic-version"] ?? "2023-06-01"),
            );
            if (typeof incoming["anthropic-beta"] === "string")
              headers.set("anthropic-beta", incoming["anthropic-beta"]);
            if (upstream.apiKey) headers.set("x-api-key", upstream.apiKey);
          } else if (upstream.apiKey) {
            headers.set("authorization", `Bearer ${upstream.apiKey}`);
          }
          const endpoint = completionEndpoint(
            upstream.baseUrl,
            upstream.protocol,
          );
          return fetch(countTokens ? endpoint + "/count_tokens" : endpoint, {
            method: "POST",
            headers,
            body: JSON.stringify(body),
            signal,
          });
        },
      },
      owner,
      setup,
    );
  }
  async close(): Promise<void> {
    await this.endpoints.close();
  }
}
