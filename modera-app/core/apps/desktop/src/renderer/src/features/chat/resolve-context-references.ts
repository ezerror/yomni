import type { ComposerContextReference } from "@modera/contracts";

export async function resolveContextReferences(
  content: string,
  references: readonly ComposerContextReference[],
  resolve: (reference: ComposerContextReference) => Promise<{ text: string; revision?: string; truncated?: boolean }>,
  errors: { unavailable: string; changed(reference: ComposerContextReference): string; limit: string },
): Promise<string> {
  let result = content;
  const unique = new Map<string, ComposerContextReference>();
  for (const reference of references) {
    const key = JSON.stringify([reference.providerId, reference.resourceId]);
    const existing = unique.get(key);
    if (existing?.revision && reference.revision && existing.revision !== reference.revision) throw new Error(errors.changed(reference));
    if (!existing || (!existing.revision && reference.revision)) unique.set(key, reference);
  }
  if (unique.size && result.length > 100000) throw new Error(errors.limit);
  for (const reference of unique.values()) {
    const value = await resolve(reference);
    if (typeof value.text !== "string") throw new Error(errors.unavailable);
    if (reference.revision && reference.revision !== value.revision) throw new Error(errors.changed(reference));
    const addition = `\n\n[Context: ${reference.title}]\n${value.text}`;
    if (value.truncated || result.length + addition.length > 100000) throw new Error(errors.limit);
    result += addition;
  }
  return result;
}
