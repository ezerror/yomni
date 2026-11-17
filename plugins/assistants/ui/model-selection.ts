import { currentSnapshot } from "./client";
import { modelEfforts, modelDefaultEffort } from "@yomni/model-catalog";
import type { ModelProfile, ModelSelection } from "@yomni/contracts";
export function readModelSelection(): ModelSelection {
  return currentSnapshot().selection;
}
export function reconcileModel(
  value: ModelSelection,
  profiles: readonly ModelProfile[],
): ModelSelection {
  const profile =
    profiles.find((item) => item.id === value.profileId) ?? profiles[0];
  if (!profile) return value;
  const retained =
    profile.id === value.profileId && profile.models.includes(value.model);
  const model = retained
    ? value.model
    : profile.models.includes(profile.defaultModel)
      ? profile.defaultModel
      : (profile.models[0] ?? "");
  return {
    ...(retained && value.harness ? { harness: value.harness } : {}),
    profileId: profile.id,
    model,
    reasoningEffort:
      retained && modelEfforts(profile, model).includes(value.reasoningEffort)
        ? value.reasoningEffort
        : modelDefaultEffort(profile, model),
  };
}
