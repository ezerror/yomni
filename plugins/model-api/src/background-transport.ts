import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import { randomBytes } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { once } from "node:events";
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
  ModelLimitError,
  ModelRequestFailedError,
  modelConnectionError,
} from "@yomni/contracts/model-inference";
import {
  MODEL_EMBEDDINGS_CONTRACT,
  MODEL_WORKER_TRANSPORT_CONTRACT,
  type ModelWorkerTransportLease,
  type ResolvedModelTransport,
} from "@yomni/contracts/model-background-transport";
import { completionEndpoint, headers as customHeaders } from "./endpoint";
import {
  decodeHarnessRequest,
  UnsupportedHarnessRequest,
  type HarnessProtocol,
} from "./harness-request";
import { sendHarnessResponse } from "./harness-response";
import { HarnessReplay } from "./harness-replay";
import { createApiModelAdapter } from "./pi-api-adapter";
import { resolveModelBudget } from "./runtime-budget";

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
const workerRequest = target
  .extend({
    lifetime: z.instanceof(AbortSignal).optional(),
    protocol: z.enum(["openai-responses", "anthropic-messages"]).optional(),
    reasoningEffort: z
      .enum([
        "none",
        "default",
        "minimal",
        "low",
        "medium",
        "high",
        "xhigh",
        "max",
      ])
      .optional(),
  })
  .strict();
const REQUEST_LIMIT = 8 * 1024 * 1024;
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
  private readonly leases = new Set<ModelWorkerTransportLease>();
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
    const lifetime = AbortSignal.any([
      this.host.signal,
      context.ownerSignal,
      ...(context.authorizationSignal ? [context.authorizationSignal] : []),
      ...(input.lifetime ? [input.lifetime] : []),
    ]);
    const establishing = AbortSignal.any([lifetime, context.signal]);
    establishing.throwIfAborted();
    const profile = await this.profile(
      input.profileId,
      input.model,
      false,
      establishing,
    );
    return this.openEndpoint(profile, input, lifetime, context.signal);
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
    const controller = new AbortController();
    const lifetime = AbortSignal.any([owner, controller.signal]);
    const establishing = AbortSignal.any([lifetime, setup]);
    establishing.throwIfAborted();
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
    const replay = new HarnessReplay();
    const token = randomBytes(32).toString("hex");
    const requests = new Set<Promise<void>>();
    const server = createServer((request, response) => {
      const pending = this.forward(
        request,
        response,
        upstream,
        wireModel,
        token,
        lifetime,
        input.protocol,
        input.model,
        replay,
        input.reasoningEffort,
      );
      requests.add(pending);
      void pending.finally(() => requests.delete(pending)).catch(() => {});
    });
    // Keep an error listener after bind so a late socket error cannot crash the process.
    server.on("error", () => {});
    let releasing: Promise<void> | undefined;
    const release = (): Promise<void> =>
      (releasing ??= Promise.resolve().then(async () => {
        controller.abort(new Error("Worker transport lease released"));
        lifetime.removeEventListener("abort", onAbort);
        this.leases.delete(lease);
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await Promise.allSettled([...requests]);
      }));
    const onAbort = () => {
      void release();
    };
    const lease: ModelWorkerTransportLease = {
      baseUrl: "",
      apiKey: token,
      model: wireModel,
      signal: lifetime,
      release,
    };
    const cancelSetup = () => {
      controller.abort(setup.reason);
    };
    setup.addEventListener("abort", cancelSetup, { once: true });
    try {
      await new Promise<void>((resolve, reject) => {
        const fail = (error: Error) => {
          server.off("listening", ready);
          reject(error);
        };
        const ready = () => {
          server.off("error", fail);
          resolve();
        };
        server.once("error", fail);
        server.once("listening", ready);
        server.listen(0, "127.0.0.1");
      });
      establishing.throwIfAborted();
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("Worker model endpoint could not start; retry");
      const result = {
        ...lease,
        baseUrl: `http://127.0.0.1:${address.port}/v1`,
      };
      this.leases.add(lease);
      lifetime.addEventListener("abort", onAbort, { once: true });
      if (lifetime.aborted) {
        await release();
        lifetime.throwIfAborted();
      }
      return result;
    } catch (error) {
      await release();
      throw error;
    } finally {
      // RPC completion aborts context.signal. A successful lease now has its own lifetime.
      setup.removeEventListener("abort", cancelSetup);
    }
  }
  async close(): Promise<void> {
    await Promise.allSettled([...this.leases].map((lease) => lease.release()));
  }
  private async forward(
    request: IncomingMessage,
    response: ServerResponse,
    profile: GatewayProfile,
    model: string,
    token: string,
    lifetime: AbortSignal,
    harness: HarnessProtocol | undefined,
    logicalModel: string,
    replay: HarnessReplay,
    selectedEffort: ReasoningEffort | undefined,
  ): Promise<void> {
    if (
      lifetime.aborted ||
      (request.headers.authorization !== `Bearer ${token}` &&
        !(
          harness === "anthropic-messages" &&
          request.headers["x-api-key"] === token
        ))
    ) {
      response.writeHead(401).end();
      return;
    }
    const protocol: ModelProtocol = harness ?? "openai-chat";
    const path = (request.url ?? "").split("?")[0]?.replace(/^\/v1\//, "/");
    const countTokens =
      path === "/messages/count_tokens" &&
      harness === "anthropic-messages" &&
      profile.protocol === harness;
    const expected =
      protocol === "openai-chat"
        ? "/chat/completions"
        : protocol === "openai-responses"
          ? "/responses"
          : "/messages";
    if (request.method !== "POST" || (path !== expected && !countTokens)) {
      response.writeHead(404).end();
      return;
    }
    const disconnected = new AbortController();
    const onClose = () => disconnected.abort();
    response.once("close", onClose);
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of request) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += bytes.length;
        if (size > REQUEST_LIMIT) {
          response.writeHead(413).end();
          return;
        }
        chunks.push(bytes);
      }
      let body: Record<string, unknown>;
      try {
        body = z
          .record(z.unknown())
          .parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        throw new UnsupportedHarnessRequest("Send a JSON model request");
      }
      body.model = model;
      const signal = AbortSignal.any([
        lifetime,
        disconnected.signal,
        AbortSignal.timeout(600000),
      ]);
      const configured = customHeaders(profile.headers);
      if (harness && harness !== profile.protocol) {
        const decoded = decodeHarnessRequest(body, harness, profile.protocol);
        const reasoningEffort =
          selectedEffort === undefined || selectedEffort === "default"
            ? decoded.reasoningEffort
            : selectedEffort;
        const budget = resolveModelBudget(profile, logicalModel);
        const cap = Math.min(
          decoded.maxOutputTokens ?? Infinity,
          budget.maxOutputTokens ?? Infinity,
        );
        const facts = profile.modelCatalog?.[logicalModel];
        const adapter = await createApiModelAdapter({
          protocol: profile.protocol,
          model,
          baseUrl: profile.baseUrl,
          apiKey: profile.apiKey,
          headers: configured,
          reasoningEffort,
          extraBody: decoded.extraBody,
          ...(profile.providerId ? { providerId: profile.providerId } : {}),
          ...(Number.isFinite(cap) ? { maxOutputTokens: cap } : {}),
          ...(facts?.contextWindow
            ? { contextWindow: facts.contextWindow }
            : {}),
          ...(facts?.reasoning === undefined
            ? {}
            : { reasoningSupported: facts.reasoning }),
        });
        const stream = adapter.stream({
          profileId: profile.id,
          model,
          signal,
          reasoningEffort,
          messages: replay.restore(decoded.messages),
          tools: decoded.tools,
          ...(Number.isFinite(cap) ? { maxOutputTokens: cap } : {}),
          recovery: { request: async () => false },
        });
        await sendHarnessResponse(
          response,
          harness,
          model,
          body.stream === true,
          decoded.identities,
          replay.capture(stream),
          signal,
        );
        return;
      }
      const headers = new Headers(configured);
      headers.set("content-type", "application/json");
      if (protocol === "anthropic-messages") {
        headers.set(
          "anthropic-version",
          String(request.headers["anthropic-version"] ?? "2023-06-01"),
        );
        if (typeof request.headers["anthropic-beta"] === "string")
          headers.set("anthropic-beta", request.headers["anthropic-beta"]);
        if (profile.apiKey) headers.set("x-api-key", profile.apiKey);
      } else if (profile.apiKey)
        headers.set("authorization", `Bearer ${profile.apiKey}`);
      const endpoint = completionEndpoint(profile.baseUrl, profile.protocol);
      const result = await fetch(
        countTokens ? endpoint + "/count_tokens" : endpoint,
        {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal,
        },
      );
      response.writeHead(result.status, {
        "content-type":
          result.headers.get("content-type") ?? "application/json",
      });
      reader = result.body?.getReader();
      if (reader)
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          if (!response.write(next.value))
            await once(response, "drain", {
              signal: AbortSignal.any([lifetime, disconnected.signal]),
            });
        }
      response.end();
    } catch (error) {
      if (response.destroyed) return;
      const unsupported = error instanceof UnsupportedHarnessRequest;
      const compatible = harness !== undefined && harness !== profile.protocol;
      const upstreamStatus =
        compatible && error instanceof ModelRequestFailedError
          ? error.httpStatus
          : undefined;
      const status =
        unsupported ||
        (compatible && error instanceof ModelLimitError && error.kind === "context")
          ? 400
          : upstreamStatus !== undefined && upstreamStatus >= 400 && upstreamStatus <= 599
            ? upstreamStatus
            : 502;
      const code = compatible ? modelConnectionError(status) : undefined;
      if (!response.headersSent)
        response.writeHead(status, {
          "content-type": "application/json",
        });
      response.end(
        JSON.stringify({
          ...(harness === "anthropic-messages" ? { type: "error" } : {}),
          error: {
            type: status < 500 ? "invalid_request_error" : "api_error",
            ...(code ? { code } : {}),
            message: unsupported
              ? (code ? `${code}: ${error.message}` : error.message)
              : (code ?? "Model request did not finish; check the selected model connection"),
          },
        }),
      );
    } finally {
      await reader?.cancel().catch(() => {});
      response.off("close", onClose);
    }
  }
}
