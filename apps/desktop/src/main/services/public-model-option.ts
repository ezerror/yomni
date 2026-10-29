import type { ModelProfile } from "@anypal/contracts";
import { modelDefaultEffort, modelEfforts } from "@anypal/model-catalog";

/** Public picker metadata, without endpoint configuration or credentials. */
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
  };
}
