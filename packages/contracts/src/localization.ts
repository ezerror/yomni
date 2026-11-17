/** Static metadata is localizable even before a plugin is enabled. IDs/schema never change. */
export type MetadataLocales = Readonly<
  Record<
    string,
    {
      name?: string | undefined;
      title?: string | undefined;
      description?: string | undefined;
    }
  >
>;
export function localizeMetadata<
  T extends { locales?: MetadataLocales | undefined },
>(value: T, locale: string): T {
  const entries = new Map(
    Object.entries(value.locales ?? {}).map(([key, messages]) => [
      normalizeLocale(key),
      messages,
    ]),
  );
  let localized = { ...value };
  for (const language of localeFallbacks(locale).reverse())
    localized = { ...localized, ...entries.get(language) };
  return localized;
}
/** Shared lookup order for host i18next and plugin dictionaries. */
export function normalizeLocale(
  locale: string | undefined,
): string | undefined {
  if (!locale) return undefined;
  try {
    return Intl.getCanonicalLocales(locale.replaceAll("_", "-"))[0];
  } catch {
    return undefined;
  }
}
export function localeFallbacks(locale: string | undefined): string[] {
  const full = normalizeLocale(locale);
  return [...new Set([...(full ? [full, full.split("-")[0]!] : []), "en"])];
}
export function resolveLocale(
  locale: string | undefined,
  supported: readonly string[],
): string {
  const normalized = new Map(
    supported.map((value) => [normalizeLocale(value), value]),
  );
  return (
    localeFallbacks(locale)
      .map((value) => normalized.get(value))
      .find(Boolean) ?? "en"
  );
}
