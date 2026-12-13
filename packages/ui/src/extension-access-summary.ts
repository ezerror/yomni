import type { ExtensionAccessRow } from "./extension-access-catalog.js";

/** Collapse repeated labels for scanning only. The underlying declarations,
 * their technical targets and their individual parameters remain inspectable. */
export function summarizeOperations(rows: readonly ExtensionAccessRow[]) {
  const summary = new Map<string, ExtensionAccessRow[]>();
  for (const row of rows) {
    const key = JSON.stringify([
      row.group.id,
      row.title,
      row.description,
      row.providerId,
      row.providerName,
      row.effects ?? [row.effect],
      row.tags,
      row.scope,
      row.state,
      row.optional,
      row.commandVisibility,
      row.reason,
      row.connection,
      row.declaredBy,
      row.serviceClients,
    ]);
    const existing = summary.get(key);
    if (existing) existing.push(row);
    else summary.set(key, [row]);
  }
  return Array.from(summary.values());
}
