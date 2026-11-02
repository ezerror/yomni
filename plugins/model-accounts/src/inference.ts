import { assertServiceCallPermissions } from "@anypal/plugin-sdk";
import type {
  PluginContext,
  ServiceCallContext,
} from "@anypal/contracts/plugin";
import type { ResolvedModelSelection } from "@anypal/contracts/model-profiles";
import {
  MODEL_INFERENCE_CONTRACT,
  type ModelInferenceEvent,
  type ModelInferenceRequest,
} from "@anypal/contracts/model-inference";
import {
  modelInferenceRequestSchema,
  modelInferenceFailure,
  streamModelInference,
} from "@anypal/model-transport";
import type { AccountService } from "./account-service";

/** Resolve the public provider reference before touching private account credentials. */
export async function* inference(
  host: PluginContext,
  accounts: AccountService,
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
    assertServiceCallPermissions(context, ["pal.models.generate"]);
    const input = modelInferenceRequestSchema.parse(
      raw,
    ) as ModelInferenceRequest;
    const selected = (await host.services!.selection!.call(
      "resolve",
      {
        profileId: input.profileId,
        model: input.model,
        reasoningEffort: input.reasoningEffort,
      },
      { signal },
    )) as ResolvedModelSelection;
    const provider = selected.provider;
    const profile = selected.profile;
    if (
      provider.owner !== host.pluginId ||
      provider.id !== "accounts" ||
      provider.service.id !== `${host.pluginId}.inference` ||
      provider.service.contract !== MODEL_INFERENCE_CONTRACT.contract ||
      provider.service.apiVersion !== MODEL_INFERENCE_CONTRACT.apiVersion ||
      (provider.service.transport ?? "clone") !== "clone" ||
      profile.connection?.kind !== "account" ||
      (profile.runtimeProvider &&
        (profile.runtimeProvider.owner !== host.pluginId ||
          profile.runtimeProvider.id !== "accounts"))
    )
      throw new Error("The model belongs to another inference provider");
    const adapter = await accounts.adapter(
      profile.connection.accountId,
      input.model,
      input.reasoningEffort,
      signal,
    );
    const maximum = profile.modelBudgets?.[input.model]?.maxOutputTokens;
    const cap =
      input.maxOutputTokens === undefined
        ? maximum
        : Math.min(input.maxOutputTokens, maximum ?? input.maxOutputTokens);
    yield* streamModelInference(
      adapter,
      {
        ...input,
        ...(cap === undefined ? {} : { maxOutputTokens: cap }),
      },
      AbortSignal.any([
        signal,
        accounts.inferenceSignal(profile.connection.accountId),
      ]),
    );
  } catch (error) {
    signal.throwIfAborted();
    yield { type: "error", error: modelInferenceFailure(error) };
  } finally {
    lifetime.abort();
  }
}
