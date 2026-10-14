type Snapshot = {
  plugins: readonly { manifest: { id: string } }[];
};

/** Import APIs also succeed when the file picker is cancelled. */
export async function newlyInstalledPlugins(
  install: () => Promise<void>,
  list: () => Promise<Snapshot>,
): Promise<string[]> {
  const before = new Set(
    (await list()).plugins.map((item) => item.manifest.id),
  );
  await install();
  return (await list()).plugins
    .filter((item) => !before.has(item.manifest.id))
    .map((item) => item.manifest.id);
}
