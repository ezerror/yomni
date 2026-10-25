import type {
  ComposerContextReference,
  ComposerConsumedReference,
} from "@anypal/contracts";

export async function resolveContextReferences(
  content: string,
  references: readonly ComposerContextReference[],
  resolve: (reference: ComposerContextReference) => Promise<{
    text: string;
    revision?: string;
    truncated?: boolean;
    consumedReferences?: readonly ComposerConsumedReference[];
  }>,
  errors: {
    unavailable: string;
    changed(reference: ComposerContextReference): string;
    limit: string;
  },
): Promise<string> {
  let result = content;
  const unique = new Map<string, ComposerContextReference>();
  for (const value of references) {
    const reference = { ...value };
    const key = JSON.stringify([reference.providerId, reference.resourceId]);
    const existing = unique.get(key);
    if (
      existing?.revision &&
      reference.revision &&
      existing.revision !== reference.revision
    )
      throw new Error(errors.changed(reference));
    if (!existing || (!existing.revision && reference.revision))
      unique.set(key, reference);
  }
  if (unique.size && result.length > 100000) throw new Error(errors.limit);
  if (unique.size > 1000) throw new Error(errors.limit);
  const resolved = new Map<
    string,
    { text: string; revision?: string; consumed: ComposerConsumedReference[] }
  >();
  for (const [key, reference] of unique) {
    const value = await resolve({ ...reference });
    if (typeof value.text !== "string") throw new Error(errors.unavailable);
    if (reference.revision && reference.revision !== value.revision)
      throw new Error(errors.changed(reference));
    if (
      value.truncated ||
      value.text.length > 100000 ||
      (value.consumedReferences?.length ?? 0) > 1000
    )
      throw new Error(errors.limit);
    const consumed = (value.consumedReferences ?? []).map((item) => ({
      ...item,
    }));
    if (
      consumed.some(
        (item) =>
          item.providerId !== reference.providerId ||
          !item.resourceId ||
          !item.revision,
      ) ||
      new Set(
        consumed.map((item) =>
          JSON.stringify([item.providerId, item.resourceId]),
        ),
      ).size !== consumed.length
    )
      throw new Error(errors.unavailable);
    resolved.set(key, {
      text: value.text,
      ...(value.revision !== undefined ? { revision: value.revision } : {}),
      consumed,
    });
  }
  const represented = new Set<string>(),
    edges = new Map<string, string[]>();
  for (const [key, value] of resolved) {
    const targets: string[] = [];
    for (const consumed of value.consumed) {
      const target = JSON.stringify([consumed.providerId, consumed.resourceId]);
      if (target === key || !resolved.has(target)) continue;
      if (resolved.get(target)!.revision !== consumed.revision)
        throw new Error(errors.changed(unique.get(target)!));
      represented.add(target);
      targets.push(target);
    }
    edges.set(key, targets);
  }
  const visited = new Set<string>(),
    visiting = new Set<string>();
  const visit = (key: string) => {
    if (visiting.has(key)) throw new Error(errors.unavailable);
    if (visited.has(key)) return;
    visiting.add(key);
    for (const target of edges.get(key) ?? []) visit(target);
    visiting.delete(key);
    visited.add(key);
  };
  for (const key of resolved.keys()) visit(key);
  for (const [key, reference] of unique) {
    if (represented.has(key)) continue;
    const addition = `\n\n[Context: ${reference.title}]\n${resolved.get(key)!.text}`;
    if (result.length + addition.length > 100000) throw new Error(errors.limit);
    result += addition;
  }
  return result;
}
