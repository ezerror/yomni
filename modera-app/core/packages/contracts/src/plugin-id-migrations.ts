/** Temporary upgrade data, never used to transfer permission grants. */
export const PLUGIN_ID_MIGRATIONS = [
  { from: "modera.pets", to: "pal.pets", dataDirectories: ["."] },
  { from: "modera.voice-input", to: "pal.voice-input", dataDirectories: ["."] },
  {
    from: "modera.default-agent",
    to: "pal.default-agent",
    dataDirectories: [],
  },
  { from: "modera.workspace", to: "pal.filesystem", dataDirectories: [] },
  { from: "modera.filesystem", to: "pal.filesystem", dataDirectories: [] },
  { from: "modera.websearch", to: "pal.websearch", dataDirectories: ["."] },
  {
    from: "modera.prompt-manager",
    to: "pal.prompt-manager",
    dataDirectories: ["."],
  },
  { from: "modera.imagegen", to: "pal.imagegen", dataDirectories: [] },
  { from: "modera.usage", to: "pal.usage", dataDirectories: ["."] },
  { from: "modera.todo", to: "pal.todo", dataDirectories: ["."] },
  { from: "modera.interaction", to: "pal.interaction", dataDirectories: [] },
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
