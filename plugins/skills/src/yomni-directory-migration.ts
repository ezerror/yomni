import {
  copyFile,
  lstat,
  stat,
  realpath,
  mkdir,
  readdir,
  rename,
  writeFile,
} from "@yomni/plugin-sdk/workspace-fs";
import { dirname, join } from "@yomni/plugin-sdk/workspace-path";
import { randomUUID } from "node:crypto";
import { missing } from "./local-skill";

const pending = new Map<string, Promise<void>>();

/** Upgrade a leased local workspace's skill root; leave the original documents intact. */
export function migrateWorkspaceSkills(
  workspace: string,
  signal: AbortSignal,
): Promise<void> {
  let operation = pending.get(workspace);
  if (!operation) {
    operation = migrate(workspace, signal).catch((error) => {
      pending.delete(workspace);
      throw error;
    });
    pending.set(workspace, operation);
  }
  return operation;
}
async function migrate(workspace: string, signal: AbortSignal) {
  const source = join(workspace, ".pal", "skills"),
    destination = join(workspace, ".yomni", "skills");
  const old = await lstat(source).catch((error) => {
    if (missing(error)) return;
    throw error;
  });
  if (!old || !(await stat(source)).isDirectory()) return;
  for (const directory of [dirname(destination), destination]) {
    const info = await lstat(directory).catch((error) => {
      if (missing(error)) return;
      throw error;
    });
    if (info?.isSymbolicLink())
      throw new Error(
        "Choose a regular Yomni skill directory before migrating workspace skills",
      );
  }
  const marker = join(destination, ".yomni-migration-v1.json");
  if (
    await lstat(marker).catch((error) => {
      if (missing(error)) return;
      throw error;
    })
  )
    return;
  await mkdir(destination, { recursive: true });
  const copyTree = async (
    from: string,
    to: string,
    ancestors = new Set<string>(),
  ): Promise<void> => {
    signal.throwIfAborted();
    const canonical = await realpath(from),
      info = await stat(from);
    if (ancestors.has(canonical))
      throw new Error(
        "A skill directory contains a circular link; the original was preserved",
      );
    if (info.isDirectory()) {
      await mkdir(to, { recursive: true });
      const nested = new Set(ancestors).add(canonical);
      for (const item of await readdir(from))
        await copyTree(join(from, item), join(to, item), nested);
    } else if (info.isFile()) await copyFile(from, to);
    else
      throw new Error(
        "A skill resource could not be copied; the original was preserved",
      );
  };
  for (const entry of await readdir(source, { withFileTypes: true })) {
    signal.throwIfAborted();
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const target = join(destination, entry.name);
    if (
      await lstat(target).catch((error) => {
        if (missing(error)) return;
        throw error;
      })
    )
      continue;
    const stage = join(destination, `.yomni-upgrade-${randomUUID()}`);
    await copyTree(join(source, entry.name), stage);
    const renameReceipts = async (root: string): Promise<void> => {
      for (const item of await readdir(root, { withFileTypes: true })) {
        if (item.isDirectory() && !item.isSymbolicLink())
          await renameReceipts(join(root, item.name));
        else if (item.isFile() && item.name === ".pal-install.json")
          await rename(
            join(root, item.name),
            join(root, ".yomni-install.json"),
          );
      }
    };
    await renameReceipts(stage);
    signal.throwIfAborted();
    await rename(stage, target);
  }
  await writeFile(marker, JSON.stringify({ source, version: 1 }));
}
