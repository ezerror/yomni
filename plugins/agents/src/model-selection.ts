import type {
  ModelSelection,
  PluginDelegationApi,
  ReasoningEffort,
} from "@yomni/contracts";

export const reasoningEfforts = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "default",
] as const satisfies readonly ReasoningEffort[];

export const MODEL_SELECTION_UNAVAILABLE_MESSAGE =
  "Choose an available model and one of its supported reasoning efforts before saving.";

type ModelOptions = Awaited<
  ReturnType<NonNullable<PluginDelegationApi["options"]>>
>;

export function isReasoningEffort(value: unknown): value is ReasoningEffort {
  return reasoningEfforts.some((effort) => effort === value);
}

export function availableReasoningEfforts(
  options: ModelOptions | undefined,
  selection: Pick<ModelSelection, "profileId" | "model">,
): readonly ReasoningEffort[] {
  const profile = options?.models.find(
    (item) => item.profileId === selection.profileId,
  );
  if (!profile?.models.includes(selection.model)) return [];
  return profile.efforts?.[selection.model] ?? [];
}

export function isSelectionAvailable(
  options: ModelOptions | undefined,
  selection: ModelSelection | undefined,
): boolean {
  return (
    !selection ||
    availableReasoningEfforts(options, selection).includes(
      selection.reasoningEffort,
    )
  );
}

export function selectAgentModel(
  options: ModelOptions | undefined,
  profileId: string,
  model: string,
  previous?: ModelSelection,
): ModelSelection {
  const available = availableReasoningEfforts(options, { profileId, model });
  const profile = options?.models.find((item) => item.profileId === profileId);
  const preferred = profile?.defaultEfforts?.[model];
  const reasoningEffort =
    previous && available.includes(previous.reasoningEffort)
      ? previous.reasoningEffort
      : preferred && available.includes(preferred)
        ? preferred
        : available[0];
  if (!reasoningEffort) throw new Error(MODEL_SELECTION_UNAVAILABLE_MESSAGE);
  return { profileId, model, reasoningEffort };
}

export function reasoningEffortLabel(
  effort: ReasoningEffort,
  locale: string,
): string {
  const labels: Record<ReasoningEffort, readonly [string, string]> = {
    none: ["None", "无"],
    minimal: ["Minimal", "最低"],
    low: ["Low", "低"],
    medium: ["Medium", "中"],
    high: ["High", "高"],
    xhigh: ["Extra high", "极高"],
    max: ["Maximum", "最高"],
    ultra: ["Ultra", "超高"],
    default: ["Model default", "模型默认"],
  };
  return labels[effort][locale.startsWith("zh") ? 1 : 0];
}
