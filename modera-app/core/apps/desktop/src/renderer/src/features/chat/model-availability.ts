import type { ModelProfile, ModelSelection } from "@modera/contracts";

/** Retaining a selection does not imply its model connection remains usable. */
export function modelAvailable(
  profiles: readonly ModelProfile[],
  selection: ModelSelection,
): boolean {
  return profiles.some(
    (profile) =>
      profile.enabled &&
      profile.id === selection.profileId &&
      profile.models.includes(selection.model),
  );
}
