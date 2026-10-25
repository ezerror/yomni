import type {
  CatalogModel,
  ModelProfile,
  ModelRuntimeBudget,
} from "@anypal/contracts";
import { findCatalogModel } from "./catalog-parser";
import { validateModelBudget } from "./runtime-budget";

/** Catalog defaults are resolved at use time, never copied over user overrides. */
export function catalogBudget(
  models: readonly CatalogModel[],
  providerId: string,
  id: string,
): ModelRuntimeBudget {
  const model = findCatalogModel(models, providerId, id);
  if (!model?.contextWindow || !model.maxOutputTokens) return {};
  const budget = {
    contextWindowTokens: model.contextWindow,
    maxOutputTokens: model.maxOutputTokens,
  };
  try {
    validateModelBudget(budget);
    return budget;
  } catch {
    return {};
  } // Published limits may not fit this runtime's budget accounting.
}

export function withCatalogBudgets<T extends ModelProfile>(
  profile: T,
  models: readonly CatalogModel[],
): T {
  return {
    ...profile,
    modelBudgets: Object.fromEntries(
      profile.models.map((id) => [
        id,
        {
          ...catalogBudget(models, profile.providerId ?? "", id),
          ...(profile.modelBudgets && Object.hasOwn(profile.modelBudgets, id)
            ? profile.modelBudgets[id]
            : {}),
        },
      ]),
    ),
  };
}
