import { cp, mkdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PLUGIN_ID_MIGRATIONS } from "@modera/contracts";
/** Copy only named historical data once. New data wins; no grants or executable state move. */
export async function migratePluginStorage(
  root: string,
  id: string,
): Promise<void> {
  const migration = PLUGIN_ID_MIGRATIONS.find((item) => item.to === id);
  if (!migration?.dataDirectories.length) return;
  const target = join(root, id);
  const marker = join(target, ".previous-storage-imported");
  if (
    await stat(marker).then(
      () => true,
      () => false,
    )
  )
    return;
  await mkdir(target, { recursive: true });
  for (const directory of migration.dataDirectories) {
    const source = join(root, migration.from, directory);
    if (
      await stat(source).then(
        (info) => info.isDirectory(),
        () => false,
      )
    )
      await cp(source, join(target, directory), {
        recursive: true,
        force: false,
        errorOnExist: false,
      });
  }
  await writeFile(marker, "1", { flag: "wx" }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    },
  );
}
