import type { KnowledgeFolder } from "./folders.ts";
export function descendants(folders: readonly KnowledgeFolder[], id: string) {
  const ids = new Set([id]);
  for (let added = true; added; ) {
    added = false;
    for (const folder of folders)
      if (ids.has(folder.parentId) && !ids.has(folder.id)) {
        ids.add(folder.id);
        added = true;
      }
  }
  return ids;
}
export function folderPath(folders: readonly KnowledgeFolder[], id: string) {
  const path: KnowledgeFolder[] = [],
    seen = new Set<string>();
  while (id && !seen.has(id)) {
    seen.add(id);
    const folder = folders.find((item) => item.id === id);
    if (!folder) break;
    path.unshift(folder);
    id = folder.parentId;
  }
  return path;
}
