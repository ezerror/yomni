/** Static metadata is localizable even before a plugin is enabled. IDs/schema never change. */
export type MetadataLocales = Readonly<
  Record<string, { name?: string; title?: string; description?: string }>
>;
export function localizeMetadata<T extends { locales?: MetadataLocales }>(
  value: T,
  locale: string,
): T {
  const language = locale.toLowerCase().split(/[-_]/)[0];
  const entries = Object.entries(value.locales ?? {});
  const exact = entries.find(
    ([key]) => key.toLowerCase() === locale.toLowerCase(),
  );
  const base =
    entries.find(([key]) => key.toLowerCase() === language) ??
    entries.find(([key]) => key.toLowerCase().split(/[-_]/)[0] === language);
  return { ...value, ...(base?.[1] ?? {}), ...(exact?.[1] ?? {}) };
}
