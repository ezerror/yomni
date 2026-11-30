import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import {
  modelInferenceRequestSchema as requestSchema,
  modelInferenceFailure as failure,
  streamModelInference,
} from "@yomni/model-transport";
import type {
  PluginContext,
  ServiceCallContext,
} from "@yomni/contracts/plugin";
import type {
  ResolvedModelSelection,
  ResolvedModelCredentials,
} from "@yomni/contracts/model-profiles";
import {
  MODEL_INFERENCE_CONTRACT,
  type ModelInferenceRequest,
  type ModelInferenceEvent,
} from "@yomni/contracts/model-inference";
import { createApiModelAdapter } from "./pi-api-adapter";
import { headers } from "./endpoint";
import { resolveModelBudget } from "./runtime-budget";
import { assertModelEndpointAvailable } from "@yomni/model-catalog";

/** A provider owns transport construction. Public bindings, never host adapter objects, select it. */
export async function* inference(
  host: PluginContext,
  raw: unknown,
  context: ServiceCallContext,
): AsyncIterable<ModelInferenceEvent> {
  const lifetime = new AbortController();
  const signal = AbortSignal.any([
    host.signal,
    context.signal,
    lifetime.signal,
  ]);
  try {
    assertServiceCallPermissions(context, ["yomni.models.generate"]);
    const input = requestSchema.parse(raw) as ModelInferenceRequest;
    const selected = (await host.services!.selection!.call(
      "resolve",
      {
        profileId: input.profileId,
        model: input.model,
        reasoningEffort: input.reasoningEffort,
      },
      { signal },
    )) as ResolvedModelSelection;
    const binding = selected.profile.runtimeProvider;
    if (
      (binding && (binding.owner !== host.pluginId || binding.id !== "api")) ||
      selected.provider.owner !== host.pluginId ||
      selected.provider.id !== "api" ||
      selected.provider.service.id !== `${host.pluginId}.inference` ||
      selected.provider.service.contract !==
        MODEL_INFERENCE_CONTRACT.contract ||
      selected.provider.service.apiVersion !==
        MODEL_INFERENCE_CONTRACT.apiVersion ||
      (selected.provider.service.transport ?? "clone") !== "clone"
    )
      throw new Error(
        "The selected model profile belongs to a different inference provider",
      );
    const credentials = (await host.services!.credentials!.call(
      "resolve",
      { id: input.profileId },
      { signal },
    )) as ResolvedModelCredentials;
    const profile = selected.profile;
    if (
      credentials.profile.id !== profile.id ||
      credentials.profile.updatedAt !== profile.updatedAt
    )
      throw new Error(
        "Model profile changed; retry with its current configuration",
      );
    if (profile.connection && profile.connection.kind !== "api")
      throw new Error("This profile belongs to another model provider");
    assertModelEndpointAvailable(profile.protocol, profile.baseUrl, input.model);
    const maxOutputTokens = resolveModelBudget(
      profile,
      input.model,
    ).maxOutputTokens;
    const cap =
      input.maxOutputTokens === undefined
        ? maxOutputTokens
        : Math.min(
            input.maxOutputTokens,
            maxOutputTokens ?? input.maxOutputTokens,
          );
    const facts = profile.modelCatalog?.[input.model];
    const adapter = await createApiModelAdapter({
      protocol: profile.protocol,
      baseUrl: profile.baseUrl,
      apiKey: credentials.apiKey,
      ...(profile.providerId ? { providerId: profile.providerId } : {}),
      model: input.model,
      reasoningEffort: input.reasoningEffort,
      headers: headers(profile.headers, input.requestId),
      promptCaching: profile.promptCaching ?? false,
      ...(cap === undefined ? {} : { maxOutputTokens: cap }),
      ...(facts?.contextWindow === undefined
        ? {}
        : { contextWindow: facts.contextWindow }),
      ...(facts?.reasoning === undefined
        ? {}
        : { reasoningSupported: facts.reasoning }),
      ...(facts?.supportsReasoningToggle === undefined
        ? {}
        : { supportsReasoningToggle: facts.supportsReasoningToggle }),
      ...(input.extraBody ? { extraBody: input.extraBody } : {}),
    });
    yield* streamModelInference(
      adapter,
      { ...input, ...(cap === undefined ? {} : { maxOutputTokens: cap }) },
      signal,
    );
  } catch (error) {
    signal.throwIfAborted();
    yield { type: "error", error: failure(error) };
  } finally {
    lifetime.abort();
  }
}
