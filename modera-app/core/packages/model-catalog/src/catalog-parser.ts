import type { CatalogModel } from "@modera/contracts";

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
      const modalities = object(model.modalities);
      const contextWindow = positive(limits.context);
      const maxOutputTokens = positive(limits.output);
      models.push({
        providerId,
        providerName:
          typeof provider.name === "string" ? provider.name : providerId,
        ...(typeof provider.api === "string" ? { baseUrl: provider.api } : {}),
        id,
        name: model.name,
        ...(contextWindow ? { contextWindow } : {}),
        ...(maxOutputTokens ? { maxOutputTokens } : {}),
        input: strings(modalities.input),
        output: strings(modalities.output),
        ...(typeof model.reasoning === "boolean"
          ? { reasoning: model.reasoning }
          : {}),
        ...(typeof model.tool_call === "boolean"
          ? { tools: model.tool_call }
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
): value is import("@modera/contracts").ModelCatalogSnapshot {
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
        (model.baseUrl === undefined || typeof model.baseUrl === "string")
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
