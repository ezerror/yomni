import type { PluginUiDescriptor, PluginUiView } from "@anypal/contracts";

function structure(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(structure);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, child]) => [key, structure(child)]),
    );
  return value;
}

/** Directory reads return fresh objects even when an unrelated plugin changes. */
export function environmentRefreshKey(
  descriptors: readonly PluginUiDescriptor[],
  revisions: Readonly<Record<string, number>>,
): string {
  const owners = [...new Set(descriptors.map((item) => item.owner))].sort();
  return JSON.stringify([
    structure(descriptors),
    revisions["*"] ?? 0,
    owners.map((owner) => [owner, revisions[owner] ?? 0]),
  ]);
}

export async function loadEnvironmentViews(
  descriptors: readonly PluginUiDescriptor[],
  read: (item: PluginUiDescriptor) => Promise<PluginUiView>,
): Promise<{ views: Record<string, PluginUiView>; failed: boolean }> {
  const results = await Promise.allSettled(
    descriptors.map(async (item) => [item.id, await read(item)] as const),
  );
  return {
    views: Object.fromEntries(
      results.flatMap((result) =>
        result.status === "fulfilled" ? [result.value] : [],
      ),
    ),
    failed: results.some((result) => result.status === "rejected"),
  };
}
