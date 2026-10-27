import type { CatalogModel, ReasoningEffort } from "@anypal/contracts";

export const MODEL_CATALOG_URL =
  "https://models.dev/experimental/v2.0/api.json";
export const LEGACY_MODEL_CATALOG_URL = "https://models.dev/api.json";
const efforts = new Set([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "default",
]);
const effort = (value: unknown): value is ReasoningEffort =>
  typeof value === "string" && efforts.has(value);
const modalities = (value: unknown) => [
  ...new Set(
    strings(value).map((v) =>
      v === "application/pdf" ? "pdf" : v.split("/")[0]!,
    ),
  ),
];

function reasoningFacts(model: Record<string, unknown>): Partial<CatalogModel> {
  const reasoning = object(object(model.capabilities).reasoning);
  if (typeof reasoning.supported === "boolean") {
    if (!reasoning.supported)
      return {
        reasoning: false,
        reasoningEfforts: [],
        supportsReasoningToggle: false,
      };
    const levels = [...new Set(strings(reasoning.effort).filter(effort))];
    const defaults = object(reasoning.default);
    const defaultEffort =
      defaults.type === "effort" && effort(defaults.value)
        ? defaults.value
        : defaults.type === "toggle"
          ? defaults.value === false
            ? "none"
            : "default"
          : undefined;
    return {
      reasoning: true,
      reasoningEfforts: levels,
      supportsReasoningToggle:
        reasoning.toggle === true || levels.includes("none"),
      ...(defaultEffort !== undefined
        ? { defaultReasoningEffort: defaultEffort }
        : {}),
    };
  }
  const options = Array.isArray(model.reasoning_options)
    ? model.reasoning_options.map(object)
    : undefined;
  return {
    ...(typeof model.reasoning === "boolean"
      ? { reasoning: model.reasoning }
      : {}),
    ...(options
      ? {
          reasoningEfforts: [
            ...new Set(
              options
                .filter((o) => o.type === "effort")
                .flatMap((o) => strings(o.values).filter(effort)),
            ),
          ],
          supportsReasoningToggle: options.some((o) => o.type === "toggle"),
        }
      : {}),
  };
}

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const strings = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string")
    : [];
const positive = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : undefined;

/** Tolerates new upstream fields, but never invents capabilities for unknown models. */
export function parseModelCatalog(document: unknown): readonly CatalogModel[] {
  const models: CatalogModel[] = [];
  for (const [providerId, rawProvider] of Object.entries(object(document))) {
    const provider = object(rawProvider);
    for (const [id, rawModel] of Object.entries(object(provider.models))) {
      if (!id || id.length > 200) continue;
      const model = object(rawModel);
      if (typeof model.name !== "string") continue;
      const limits = object(model.limit);
      const modes = object(model.modalities);
      const api = object(model.api);
      const baseUrl =
        provider.api ??
        object(api["chat-completions"]).base_url ??
        object(api.messages).base_url;
      const contextWindow = positive(limits.context);
      const maxOutputTokens = positive(limits.output);
      models.push({
        providerId,
        providerName:
          typeof provider.name === "string" ? provider.name : providerId,
        ...(typeof baseUrl === "string" ? { baseUrl } : {}),
        id,
        name: model.name,
        ...(contextWindow ? { contextWindow } : {}),
        ...(maxOutputTokens ? { maxOutputTokens } : {}),
        input: modalities(modes.input),
        output: modalities(modes.output),
        ...reasoningFacts(model),
        ...(typeof (
          model.tool_call ?? object(object(model.capabilities).tools).supported
        ) === "boolean"
          ? {
              tools: (model.tool_call ??
                object(object(model.capabilities).tools).supported) as boolean,
            }
          : {}),
      });
    }
  }
  if (!models.length) throw new Error("Invalid or empty model catalog");
  return models.sort(
    (a, b) =>
      a.providerName.localeCompare(b.providerName) || a.id.localeCompare(b.id),
  );
}

export function validCatalogSnapshot(
  value: unknown,
): value is import("@anypal/contracts").ModelCatalogSnapshot {
  const snapshot = object(value);
  return (
    typeof snapshot.source === "string" &&
    typeof snapshot.updatedAt === "string" &&
    Number.isFinite(Date.parse(snapshot.updatedAt)) &&
    Array.isArray(snapshot.models) &&
    snapshot.models.length > 0 &&
    snapshot.models.every((raw: unknown) => {
      const model = object(raw);
      return (
        ["id", "name", "providerId", "providerName"].every(
          (key) => typeof model[key] === "string",
        ) &&
        ["input", "output"].every(
          (key) =>
            Array.isArray(model[key]) &&
            (model[key] as unknown[]).every((v) => typeof v === "string"),
        ) &&
        ["contextWindow", "maxOutputTokens"].every(
          (key) =>
            model[key] === undefined || positive(model[key]) !== undefined,
        ) &&
        (model.baseUrl === undefined || typeof model.baseUrl === "string") &&
        (model.reasoning === undefined ||
          typeof model.reasoning === "boolean") &&
        (model.supportsReasoningToggle === undefined ||
          typeof model.supportsReasoningToggle === "boolean") &&
        (model.reasoningEfforts === undefined ||
          (Array.isArray(model.reasoningEfforts) &&
            model.reasoningEfforts.every(effort))) &&
        (model.defaultReasoningEffort === undefined ||
          effort(model.defaultReasoningEffort))
      );
    })
  );
}

/** Match exact provider + ID. A proxy's IDs do not establish its capabilities. */
export function findCatalogModel(
  models: readonly CatalogModel[],
  providerId: string,
  id: string,
) {
  return models.find(
    (model) => model.providerId === providerId && model.id === id,
  );
}
