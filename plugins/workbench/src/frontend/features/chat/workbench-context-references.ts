import type {
  ComposerConsumedReference,
  ComposerContextReference,
} from "@anypal/contracts";

/** Graph ownership is explicit; equal text is not evidence of equal sources. */
export function workbenchContextReferences(
  references: readonly ComposerContextReference[],
  graph?: ComposerContextReference,
  consumed: readonly ComposerConsumedReference[] = [],
): ComposerContextReference[] {
  if (!graph) return [...references];
  const represented = new Map<string, string>();
  for (const reference of consumed) {
    const key = JSON.stringify([reference.providerId, reference.resourceId]);
    if (!reference.revision || represented.has(key))
      throw new Error("Invalid consumed graph reference");
    represented.set(key, reference.revision);
  }
  const remaining = references.filter((reference) => {
    const revision = represented.get(
      JSON.stringify([reference.providerId, reference.resourceId]),
    );
    if (revision === undefined) return true;
    if (reference.revision !== revision)
      throw new Error(
        "Graph reference revision changed; synchronize before sending",
      );
    return false;
  });
  return [...remaining, graph];
}
