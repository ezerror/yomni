import { mkdir, rm } from "node:fs/promises";
import { join, resolve, dirname } from "node:path";

/** Fresh format: old documents, originals, indexes and choices are discarded, never migrated. */
export async function initializeStorage(storagePath: string) {
  const base = resolve(storagePath);
  for (const entry of ["projects", "indexes", "selections", "libraries.json"]) {
    const target = resolve(base, entry);
    if (dirname(target) !== base) throw new Error("知识库存储目录无效");
    await rm(target, { recursive: true, force: true });
  }
  const root = join(base, "filesystem");
  await mkdir(root, { recursive: true });
  return root;
}
