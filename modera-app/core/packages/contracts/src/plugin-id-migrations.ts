/** Temporary upgrade data, never used to transfer permission grants. */
export const PLUGIN_ID_MIGRATIONS = [
  { from: "modera.search", to: "pal.search", dataDirectories: [] },
  {
    from: "modera.notifications",
    to: "pal.notifications",
    dataDirectories: [],
  },
  { from: "modera.file-manager", to: "pal.file-manager", dataDirectories: [] },
  { from: "modera.terminal", to: "pal.terminal", dataDirectories: [] },
  { from: "modera.git", to: "pal.git", dataDirectories: ["turn-changes"] },
] as const;
export function currentPluginId(id: string): string {
  return PLUGIN_ID_MIGRATIONS.find((item) => item.from === id)?.to ?? id;
}
export function currentContributionId(id: string): string {
  const migration = PLUGIN_ID_MIGRATIONS.find((item) =>
    id.startsWith(item.from + "."),
  );
  return migration ? migration.to + id.slice(migration.from.length) : id;
}
