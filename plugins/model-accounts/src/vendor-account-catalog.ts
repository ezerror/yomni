import type { CatalogModel } from "@anypal/contracts/model-profiles";

/**
 * The models.dev provider that publishes a signed-in vendor's models.
 *
 * pi-ai splits one vendor per sign-in path: a ChatGPT subscription signs in as
 * `openai-codex`, while models.dev publishes those models under plain `openai`.
 * Without the alias the catalog lookup cannot find a single entry, so account
 * metadata would silently stay at the frozen pi-ai snapshot.
 */
const PROVIDER_ALIASES: Readonly<Record<string, string>> = {
  "openai-codex": "openai",
};

export function catalogProviderFor(vendorId: string): string {
  const key = vendorId.trim().toLowerCase();
  return PROVIDER_ALIASES[key] ?? key;
}

/**
 * models.dev facts for one model of one vendor account.
 *
 * A vendor without a catalog entry (a gateway such as `radius`, or an alias
 * models.dev does not publish) returns undefined; callers keep the pi-ai
 * baseline rather than inventing capabilities.
 */
export function accountCatalogEntry(
  models: readonly CatalogModel[],
  vendorId: string,
  modelId: string,
): CatalogModel | undefined {
  return models.find(
    (model) =>
      model.providerId === catalogProviderFor(vendorId) && model.id === modelId,
  );
}
