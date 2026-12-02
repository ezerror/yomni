import type {
  AgentHarnessOption,
  ModelProfile,
} from "@yomni/contracts/model-profiles";
import { modelDefaultEffort, modelEfforts } from "./model-configuration";

function subscriptionEfforts(
  profile: ModelProfile,
  model: string,
  harness: AgentHarnessOption,
) {
  const byModel = harness.subscriptionModelReasoningEfforts;
  return profile.connection?.kind === "account" &&
    byModel && Object.hasOwn(byModel, model)
    ? byModel[model]
    : undefined;
}

/** Both the picker and run resolution use this model-specific route decision. */
export function harnessRoute(
  profile: ModelProfile,
  model: string,
  harness: AgentHarnessOption,
) {
  if (harness.protocol && profile.connection?.kind === "account")
    return harness.protocol === "openai-chat"
      ? undefined
      : profile.workerRoutes?.[model]?.[harness.protocol];
  const configuration = profile.modelConfigurations?.[model];
  if (
    !harness.protocol ||
    harness.protocol === profile.protocol ||
    configuration?.protocolEndpoints?.[harness.protocol]
  )
    return "direct" as const;
  return "compatible" as const;
}

export function modelHarnesses(
  profile: ModelProfile | undefined,
  model: string,
) {
  if (!profile) return [];
  const disabled =
    profile.modelConfigurations?.[model]?.disabledCompatibilityHarnesses;
  return (profile.harnesses ?? []).flatMap((harness) => {
    if (harness.protocol && profile.modelCatalog?.[model]?.tools === false)
      return [];
    const mode = harnessRoute(profile, model, harness);
    if (!mode) return [];
    if (mode === "compatible" && disabled?.includes(harness.id)) return [];
    if (mode === "direct") {
      const nativeEfforts = subscriptionEfforts(profile, model, harness);
      const allowed = harness.directReasoningEfforts;
      if (nativeEfforts === undefined && allowed &&
          !modelEfforts(profile, model).some((level) => allowed.includes(level)))
        return [];
    }
    return [{ ...harness, mode }];
  });
}

export function harnessEfforts(
  profile: ModelProfile | undefined,
  model: string,
  harnessId?: string,
) {
  const efforts = modelEfforts(profile, model);
  const harness = profile?.harnesses?.find((item) => item.id === harnessId);
  if (
    !profile ||
    !harness ||
    harnessRoute(profile, model, harness) !== "direct"
  )
    return efforts;
  const allowed = harness.directReasoningEfforts;
  return subscriptionEfforts(profile, model, harness) ??
    (allowed ? efforts.filter((level) => allowed.includes(level)) : efforts);
}

export function modelSupportsFastMode(
  profile: ModelProfile | undefined,
  model: string,
  harnessId?: string,
): boolean {
  if (profile?.connection?.kind !== "account")
    return profile?.modelConfigurations?.[model]?.supportsFastMode === true;
  if (!harnessId) return false;
  const harness = modelHarnesses(profile, model).find(
    (item) => item.id === harnessId,
  );
  return (
    harness?.mode === "direct" &&
    harness.directFastModels?.includes(model) === true
  );
}

export function harnessDefaultEffort(
  profile: ModelProfile,
  model: string,
  harnessId?: string,
) {
  const preferred = modelDefaultEffort(profile, model);
  const efforts = harnessEfforts(profile, model, harnessId);
  return efforts.includes(preferred) ? preferred : (efforts[0] ?? "default");
}
