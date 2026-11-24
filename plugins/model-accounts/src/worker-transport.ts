import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import {
  MODEL_WORKER_TRANSPORT_CONTRACT,
  type ResolvedModelTransport,
} from "@yomni/contracts/model-background-transport";
import { ModelRequestFailedError } from "@yomni/contracts/model-inference";
import type {
  ModelProtocol,
  ModelWorkerRoutes,
} from "@yomni/contracts/model-profiles";
import type {
  PluginContext,
  ServiceCallContext,
} from "@yomni/contracts/plugin";
import {
  WorkerEndpoints,
  workerRequest,
} from "@yomni/model-transport/worker-endpoint";
import { chatgptAccountId } from "./account-usage";
import type { AccountService } from "./account-service";
import { z } from "zod";

const accountWorkerRequest = workerRequest.extend({
  fastMode: z.boolean().optional(),
});

const projectedApis = new Set([
  "anthropic-messages",
  "azure-openai-responses",
  "bedrock-converse-stream",
  "google-generative-ai",
  "google-vertex",
  "mistral-conversations",
  "openai-codex-responses",
  "openai-completions",
  "openai-responses",
  "pi-messages",
]);

export function accountWorkerRoutes(
  vendorId: string,
  api: string,
): ModelWorkerRoutes {
  if (!projectedApis.has(api)) return {};
  return {
    "openai-responses":
      vendorId === "openai-codex" && api === "openai-codex-responses"
        ? "direct"
        : "compatible",
    "anthropic-messages": "compatible",
  };
}

function projectionProtocol(api: string): ModelProtocol {
  if (api === "anthropic-messages") return api;
  if (
    api === "openai-codex-responses" ||
    api === "openai-responses" ||
    api === "azure-openai-responses"
  )
    return "openai-responses";
  return "openai-chat";
}

/** Reuses the selected account's OAuth session for the unconverted Codex Responses stream. */
async function sendChatgpt(
  body: Record<string, unknown>,
  access: string | undefined,
  fastMode: boolean | undefined,
  signal: AbortSignal,
): Promise<Response> {
  signal.throwIfAborted();
  const accountId = chatgptAccountId(access);
  if (!access || !accountId)
    throw new ModelRequestFailedError(
      "rejected",
      "Sign in to the selected ChatGPT account",
      { httpStatus: 401 },
    );
  // The subscription HTTP endpoint is stateless. Codex supplies the complete input.
  if (body.previous_response_id || body.conversation || body.stream !== true)
    throw new ModelRequestFailedError(
      "rejected",
      "ChatGPT requires a streamed request with full context",
      { httpStatus: 400 },
    );
  const {
    max_output_tokens: _max,
    prompt_cache_retention: _retention,
    service_tier: _tier,
    ...payload
  } = body;
  const result = await fetch(
    "https://chatgpt.com/backend-api/codex/responses",
    {
      method: "POST",
      redirect: "error",
      headers: {
        authorization: `Bearer ${access}`,
        "chatgpt-account-id": accountId,
        "content-type": "application/json",
        accept: "text/event-stream",
        "openai-beta": "responses=experimental",
        originator: "yomni",
      },
      body: JSON.stringify({
        ...payload,
        ...(fastMode === undefined
          ? {}
          : { service_tier: fastMode ? "priority" : "default" }),
        store: false,
        instructions:
          typeof body.instructions === "string" && body.instructions.trim()
            ? body.instructions
            : "You are a helpful assistant.",
      }),
      signal,
    },
  );
  if (!result.ok) {
    await result.body?.cancel();
    throw new ModelRequestFailedError(
      "rejected",
      "ChatGPT rejected the model request",
      { httpStatus: result.status },
    );
  }
  return result;
}

export class AccountWorkerTransport {
  private readonly endpoints = new WorkerEndpoints();

  constructor(
    private readonly host: PluginContext,
    private readonly accounts: AccountService,
  ) {}

  async lease(raw: unknown, context: ServiceCallContext) {
    assertServiceCallPermissions(context, ["yomni.models.generate"]);
    const input = accountWorkerRequest.parse(raw);
    if (!context.ownerSignal || !input.protocol)
      throw new Error(
        "Account worker leases require a calling activation and native protocol",
      );
    const owner = AbortSignal.any([
      this.host.signal,
      context.ownerSignal,
      ...(context.authorizationSignal ? [context.authorizationSignal] : []),
      ...(input.lifetime ? [input.lifetime] : []),
    ]);
    const establishing = AbortSignal.any([owner, context.signal]);
    establishing.throwIfAborted();
    const selected = (await this.host.services!.selection!.call(
      "resolveTransport",
      { profileId: input.profileId, model: input.model },
      {
        signal: establishing,
        ...(context.projectId ? { projectId: context.projectId } : {}),
        ...(context.sessionId ? { sessionId: context.sessionId } : {}),
      },
    )) as ResolvedModelTransport;
    const { provider, profile } = selected;
    if (
      provider.owner !== this.host.pluginId ||
      provider.id !== "accounts" ||
      provider.kind !== "account" ||
      provider.workerTransport?.id !==
        `${this.host.pluginId}.worker-transport` ||
      provider.workerTransport.contract !==
        MODEL_WORKER_TRANSPORT_CONTRACT.contract ||
      provider.workerTransport.apiVersion !==
        MODEL_WORKER_TRANSPORT_CONTRACT.apiVersion ||
      provider.workerTransport.transport !== "reference" ||
      profile.id !== input.profileId ||
      profile.connection?.kind !== "account" ||
      !profile.enabled ||
      !profile.models.includes(input.model) ||
      profile.modelCatalog?.[input.model]?.tools === false
    )
      throw new Error(
        "Choose an enabled subscription model owned by this provider",
      );
    const { accountId } = profile.connection;
    const lifetime = AbortSignal.any([
      owner,
      this.accounts.inferenceSignal(accountId),
    ]);
    const active = AbortSignal.any([lifetime, context.signal]);
    const { model, account } = await this.accounts.workerModel(
      accountId,
      input.model,
      active,
    );
    const route = accountWorkerRoutes(account.vendorId, model.api)[
      input.protocol
    ];
    if (
      !route ||
      route !== profile.workerRoutes?.[input.model]?.[input.protocol] ||
      (input.fastMode !== undefined && route !== "direct")
    )
      throw new Error(
        "The subscription model does not offer this engine route",
      );
    const connection = { ...input, protocol: input.protocol };
    return this.endpoints.open(
      connection,
      route === "direct"
        ? {
            send: async (body, _headers, _countTokens, signal) => {
              let access: string | undefined;
              try {
                access = await this.accounts.chatgptAccess(
                  accountId,
                  input.model,
                  signal,
                );
              } catch {
                signal.throwIfAborted();
                throw new ModelRequestFailedError(
                  "rejected",
                  "Sign in to the selected ChatGPT account",
                  { httpStatus: 401 },
                );
              }
              return sendChatgpt(body, access, input.fastMode, signal);
            },
          }
        : {
            upstreamProtocol: projectionProtocol(model.api),
            maxOutputTokens:
              profile.modelBudgets?.[input.model]?.maxOutputTokens,
            adapter: ({ reasoningEffort, signal }) =>
              this.accounts.adapter(
                accountId,
                input.model,
                reasoningEffort,
                signal,
              ),
          },
      lifetime,
      context.signal,
    );
  }

  close(): Promise<void> {
    return this.endpoints.close();
  }
}
