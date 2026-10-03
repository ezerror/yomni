import type { ComposerContextReference } from "@modera/contracts";

export async function resolveContextReferences(
  content: string,
  references: readonly ComposerContextReference[],
  resolve: (reference: ComposerContextReference) => Promise<{ text: string; revision?: string; truncated?: boolean }>,
  errors: { unavailable: string; changed(reference: ComposerContextReference): string; limit: string },
): Promise<string> {
  let result = content;
  for (const reference of new Map(references.map(item => [JSON.stringify([item.providerId, item.resourceId]), item])).values()) {
    const value = await resolve(reference);
    if (typeof value.text !== "string") throw new Error(errors.unavailable);
    if (reference.revision && reference.revision !== value.revision) throw new Error(errors.changed(reference));
    if (value.truncated || result.length + value.text.length > 100000) throw new Error(errors.limit);
    result += `\n\n[Context: ${reference.title}]\n${value.text}`;
  }
  return result;
}
