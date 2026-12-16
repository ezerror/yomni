import {
  harnessEfforts,
  cliReasoningLevel,
  resolveCliModelVariant,
  harnessDefaultEffort,
  modelDefaultEffort,
  modelSupportsFastMode,
} from "@yomni/model-catalog";
import {
  preferenceKey,
  readPreference,
} from "@yomni/ui-runtime/preference-storage";
import { useCallback, useEffect, useRef, useState } from "react";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import type { ModelProfile, ModelSelection } from "@yomni/contracts";
const key = preferenceKey("modelSelection");
export function readModelSelection(): ModelSelection {
  try {
    const value = JSON.parse(readPreference("modelSelection") || "null");
    if (
      value &&
      typeof value.profileId === "string" &&
      typeof value.model === "string" &&
      [
        "none",
        "minimal",
        "low",
        "medium",
        "high",
        "xhigh",
        "max",
        "ultra",
        "default",
      ].includes(value.reasoningEffort)
    )
      return value;
  } catch {
    /* Invalid/stale preference falls back to available profiles. */
  }
  return { profileId: "", model: "", reasoningEffort: "none" };
}
export function reconcileModel(
  value: ModelSelection,
  profiles: readonly ModelProfile[],
): ModelSelection {
  const profile = profiles.find((p) => p.id === value.profileId) ?? profiles[0];
  if (!profile) return value;
  value = resolveCliModelVariant(profile, value);
  const retained =
    profile.id === value.profileId && profile.models.includes(value.model);
  // Keep an unavailable native choice visible until the user reselects.
  // Silently substituting the first model could send a prompt elsewhere.
  if (
    !retained &&
    profile.id === value.profileId &&
    value.model &&
    profile.connection?.kind === "agent"
  )
    return value;
  const model = retained
    ? value.model
    : profile.models.includes(profile.defaultModel)
      ? profile.defaultModel
      : (profile.models[0] ?? "");
  const reasoningEffort =
    (retained || !profile.modelCatalog?.[model]) &&
    harnessEfforts(profile, model, retained ? value.harness : undefined).includes(value.reasoningEffort)
      ? value.reasoningEffort
      : retained && value.harness
        ? harnessDefaultEffort(profile, model, value.harness)
        : modelDefaultEffort(profile, model);
  const cliReasoning =
    profile.connection?.kind === "agent"
      ? cliReasoningLevel(
          profile.modelConfigurations?.[model]?.cliReasoningOptions,
          retained ? value.cliReasoning : undefined,
        )
      : undefined;
  const fastMode =
    retained && modelSupportsFastMode(profile, model, value.harness)
      ? value.fastMode
      : undefined;
  return retained &&
    fastMode === value.fastMode &&
    reasoningEffort === value.reasoningEffort &&
    cliReasoning === value.cliReasoning
    ? value
    : {
        ...(retained && value.harness ? { harness: value.harness } : {}),
        profileId: profile.id,
        model,
        reasoningEffort,
        ...(fastMode !== undefined ? { fastMode } : {}),
        ...(cliReasoning ? { cliReasoning } : {}),
      };
}
export function useGlobalModel(profiles: readonly ModelProfile[]) {
  const { models } = useApplicationServices();
  const revision = useRef(0);
  const [selection, setSelection] = useState(readModelSelection);
  const choose = useCallback((value: ModelSelection) => {
    revision.current++;
    setSelection(value);
    void models.setDefault(value).catch((cause: unknown) => {
      console.warn("Could not persist the default model", cause);
    });
  }, [models]);
  useEffect(() => {
    const request = ++revision.current;
    setSelection((value) => reconcileModel(value, profiles));
    // Profile revisions also carry default changes made from Settings.
    if (!profiles.length) return;
    void models.getDefault().then(value => {
      if (value && revision.current === request) {
        setSelection(reconcileModel(value, profiles));
      }
    }).catch((cause: unknown) => console.warn("Could not read the default model", cause));
    return () => { revision.current++; };
  }, [models, profiles]);
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(selection));
    } catch {
      /* Session state still works without storage. */
    }
  }, [selection]);
  return [selection, choose] as const;
}
