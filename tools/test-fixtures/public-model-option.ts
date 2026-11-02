import type { ModelProfile, PluginModelOption } from "@anypal/contracts";
import { modelDefaultEffort, modelEfforts } from "@anypal/model-catalog";

/** Metadata fixture builder for scheduling protocol doubles; no provider or storage. */
export function publicModelOption(
  profile: ModelProfile,
  models: readonly string[],
) {
  return {
    profileId: profile.id,
    name: profile.name,
    models: [...models],
    efforts: Object.fromEntries(
      models.map((model) => [model, [...modelEfforts(profile, model)]]),
    ),
    defaultEfforts: Object.fromEntries(
      models.map((model) => [model, modelDefaultEffort(profile, model)]),
    ),
    ...(profile.connection?.kind === "agent"
      ? {
          cliReasoningOptions: Object.fromEntries(
            models.map((model) => [
              model,
              (
                profile.modelConfigurations?.[model]?.cliReasoningOptions ?? []
              ).map(({ id, label }) => ({ id, label })),
            ]),
          ),
        }
      : {}),
  } satisfies PluginModelOption;
}
