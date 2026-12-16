import type {
  AgentModel,
  CatalogModel,
  ModelProfile,
  ModelSelection,
  ReasoningEffort,
} from "@yomni/contracts";

const DEFAULT_REASONING_EFFORTS: readonly ReasoningEffort[] = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "default",
];
export const REASONING_EFFORTS: readonly ReasoningEffort[] = [
  ...DEFAULT_REASONING_EFFORTS,
  "ultra",
];

export function catalogEfforts(
  model: CatalogModel | undefined,
): readonly ReasoningEffort[] | undefined {
  if (!model) return undefined;
  if (model.reasoning === false) return ["none"];
  if (
    model.reasoning === undefined &&
    model.reasoningEfforts === undefined &&
    model.supportsReasoningToggle === undefined
  )
    return undefined;
  const efforts = model.reasoningEfforts?.filter((e) => e !== "none") ?? [];
  return [
    ...(model.supportsReasoningToggle ||
    model.reasoningEfforts?.includes("none")
      ? ["none" as const]
      : []),
    ...(efforts.length ? efforts : ["default" as const]),
  ];
}

export function withCatalogModels<T extends ModelProfile>(
  profile: T,
  models: readonly CatalogModel[],
): T {
  if (profile.connection && profile.connection.kind !== "api") return profile;
  return {
    ...profile,
    modelCatalog: Object.fromEntries(
      models
        .filter(
          (m) =>
            m.providerId === profile.providerId &&
            profile.models.includes(m.id),
        )
        .map((m) => [m.id, m]),
    ),
  };
}

/** Image overrides affect presentation and attachment validation consistently. */
export function modelInputModalities(
  model: CatalogModel | undefined,
  supportsImages?: boolean,
): readonly string[] | undefined {
  if (!model) return supportsImages ? ["image"] : undefined;
  return [
    ...model.input.filter((mode) => mode !== "image"),
    ...((supportsImages ?? model.input.includes("image")) ? ["image"] : []),
  ];
}

export function modelLabel(
  profile: ModelProfile | undefined,
  model: string,
): string {
  const config = profile?.modelConfigurations;
  return config && Object.hasOwn(config, model)
    ? config[model]?.alias || model
    : model;
}

export function modelEfforts(
  profile: ModelProfile | undefined,
  model: string,
): readonly ReasoningEffort[] {
  const config = profile?.modelConfigurations;
  const catalog = catalogEfforts(profile?.modelCatalog?.[model]);
  if (catalog) return catalog;
  return config && Object.hasOwn(config, model)
    ? (config[model]?.reasoningEfforts ?? DEFAULT_REASONING_EFFORTS)
    : DEFAULT_REASONING_EFFORTS;
}

export function modelDefaultEffort(
  profile: ModelProfile,
  model: string,
): ReasoningEffort {
  const config = profile.modelConfigurations;
  const requested =
    config && Object.hasOwn(config, model)
      ? config[model]?.defaultReasoningEffort
      : undefined;
  const allowed = modelEfforts(profile, model);
  const catalogDefault = profile.modelCatalog?.[model]?.defaultReasoningEffort;
  return requested && allowed.includes(requested)
    ? requested
    : catalogDefault && allowed.includes(catalogDefault)
      ? catalogDefault
      : (allowed[0] ?? "none");
}

/** Headers here are public configuration, never an alternate credential store. */
export function validateModelHeaders(
  headers: Readonly<Record<string, string>> = {},
): void {
  if (Object.keys(headers).length > 32)
    throw new Error("Too many custom headers");
  for (const [name, value] of Object.entries(headers)) {
    if (
      !/^[!#$%&'*+.^_`|~0-9a-z-]+$/i.test(name) ||
      /^(authorization|proxy-authorization|cookie|set-cookie|host|content-length|content-type|connection|transfer-encoding|x-api-key|api-key)$/i.test(
        name,
      ) ||
      /[\r\n]/.test(value) ||
      value.length > 2000
    )
      throw new Error(`Invalid or reserved header: ${name}`);
  }
}

/** Project an older, combined native ID onto the current picker's model
 * and level. Never infer a variant from a name, mutate a saved selection,
 * or use a disabled model's metadata to make another model selectable. */
export function resolveCliModelVariant(
  profile: ModelProfile | undefined,
  value: ModelSelection,
): ModelSelection {
  if (
    !profile?.enabled ||
    profile.id !== value.profileId ||
    profile.purpose === "embedding" ||
    profile.connection?.kind !== "agent" ||
    !value.model ||
    profile.models.includes(value.model) ||
    profile.availableModels?.includes(value.model)
  )
    return value;

  let match: ModelSelection | undefined;
  for (const model of profile.models) {
    const levels = profile.modelConfigurations?.[model]?.cliReasoningOptions;
    if (!levels) continue;
    for (const level of levels) {
      if (level.variantModelId !== value.model) continue;
      // Ambiguous mappings and unavailable user overrides require reselection.
      if (
        match ||
        (value.cliReasoning && !levels.some((item) => item.id === value.cliReasoning))
      )
        return value;
      match = { ...value, model, cliReasoning: value.cliReasoning ?? level.id };
    }
  }
  return match ?? value;
}

/** A stale native selection stays identifiable as a disabled row. This
 * list is for display only. Availability always uses profile.models. */
export function pickerModelIds(profile: ModelProfile, selection: ModelSelection) {
  const models = new Set(profile.models);
  const model = selection.model;
  if (
    model &&
    profile.id === selection.profileId &&
    (profile.connection?.kind === "agent" || profile.modelLifecycle?.[model])
  )
    models.add(model);
  return [...models];
}

/** Native IDs need not belong to the API effort enum. */
export function cliReasoningLevel(
  options: AgentModel["reasoningOptions"],
  selected?: string,
) {
  return (
    options?.find((option) => option.id === selected)?.id ??
    options?.find((option) => option.isDefault)?.id ??
    (options?.length === 1 ? options[0]?.id : undefined)
  );
}

/** The catalog for the active connection owns both the row summary and its controls. */
export function modelPickerCapabilities(
  profile: ModelProfile | undefined,
  model: string,
  discovered?: AgentModel,
) {
  const config = profile?.modelConfigurations?.[model];
  const cli = profile?.connection?.kind === "agent";
  const catalog = profile?.modelCatalog?.[model];
  const nativeOptions = cli
    ? (discovered?.reasoningOptions ?? config?.cliReasoningOptions)
    : undefined;
  const images = discovered?.images ?? config?.cliImages;
  return {
    nativeOptions,
    fastMode:
      cli &&
      (discovered?.supportsFastMode ?? config?.supportsFastMode ?? false),
    input: cli
      ? images
        ? ["image"]
        : undefined
      : modelInputModalities(catalog, config?.supportsImages),
    reasoning: cli
      ? nativeOptions?.some((option) => option.id !== "none")
      : (catalog?.reasoning ??
        config?.reasoningEfforts?.some((effort) => effort !== "none")),
    tools: catalog?.tools,
    contextWindow:
      profile?.modelBudgets?.[model]?.contextWindowTokens ??
      catalog?.contextWindow,
  };
}
