import { cliReasoningLevel } from "./model-configuration";
import type {
  ModelProfile,
  ModelSelection,
} from "@yomni/contracts/model-profiles";
import {
  modelHarnesses,
  harnessDefaultEffort,
  harnessEfforts,
  modelSupportsFastMode,
} from "./harness-routes";

/** Only routes explicitly paired by the publishing provider share a source row. */
export function pickerEngines(
  profiles: readonly ModelProfile[],
  selection: ModelSelection,
) {
  const selected = profiles.find(
    (profile) => profile.id === selection.profileId,
  );
  const native = profiles.find(
    (profile) =>
      profile.enabled &&
      profile.connection?.kind === "agent" &&
      profile.id === (selected?.nativeProfileId ?? selected?.id) &&
      profile.models.includes(selection.model),
  );
  const account = native
    ? profiles.find(
        (profile) =>
          profile.enabled &&
          profile.nativeProfileId === native.id &&
          profile.models.includes(selection.model),
      )
    : undefined;
  const routed =
    account ?? (selected?.connection?.kind !== "agent" ? selected : undefined);
  const options = modelHarnesses(routed, selection.model).map((route) => ({
    value: route.id,
    label: route.name,
    mode: route.mode,
    profile: routed!,
  }));
  const cli = native?.connection;
  const nativeOption =
    native && cli?.kind === "agent"
      ? [{ value: "", label: cli.adapterName ?? native.name, profile: native }]
      : [];
  const choices = [...nativeOption, ...options];
  return {
    choices,
    rowProfileId: native?.id ?? selection.profileId,
    select(engine: string): ModelSelection | undefined {
      const target = choices.find((option) => option.value === engine)?.profile;
      if (!target) return;
      const harness = engine || undefined;
      const efforts = harnessEfforts(target, selection.model, harness);
      const cliReasoning = target.connection?.kind === "agent"
        ? cliReasoningLevel(
            target.modelConfigurations?.[selection.model]?.cliReasoningOptions,
            target.id === selection.profileId ? selection.cliReasoning : undefined,
          )
        : undefined;
      return {
        ...(cliReasoning ? { cliReasoning } : {}),
        profileId: target.id,
        model: selection.model,
        harness,
        reasoningEffort: efforts.includes(selection.reasoningEffort)
          ? selection.reasoningEffort
          : harnessDefaultEffort(target, selection.model, harness),
        ...(target.id === selection.profileId &&
        modelSupportsFastMode(target, selection.model, harness) &&
        selection.fastMode !== undefined
          ? { fastMode: selection.fastMode }
          : {}),
      };
    },
  };
}
