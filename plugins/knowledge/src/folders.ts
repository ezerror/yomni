import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export interface KnowledgeFolder {
  id: string;
  name: string;
  parentId: string;
}
export function folderDescendants(
  folders: readonly KnowledgeFolder[],
  id: string,
) {
  const result = new Set([id]);
  for (let added = true; added; ) {
    added = false;
    for (const folder of folders)
      if (result.has(folder.parentId) && !result.has(folder.id)) {
        result.add(folder.id);
        added = true;
      }
  }
  return result;
}
/** Count a document once in its folder and in each ancestor. */
export function folderDocumentCounts(
  folders: readonly KnowledgeFolder[],
  documents: readonly { folderId?: string }[],
) {
  const parents = new Map(folders.map(folder => [folder.id, folder.parentId]));
  const counts = new Map(folders.map(folder => [folder.id, 0]));
  for (const document of documents) {
    const seen = new Set<string>();
    let id = document.folderId;
    while (id && parents.has(id) && !seen.has(id)) {
      seen.add(id);
      counts.set(id, counts.get(id)! + 1);
      id = parents.get(id);
    }
  }
  return Object.fromEntries(counts);
}

export class FolderStore {
  private writes: Promise<unknown> = Promise.resolve();
  constructor(private readonly root: string) {}
  private path(library: string) {
    return join(
      this.root,
      "projects",
      createHash("sha256").update(library).digest("hex"),
      "folders.json",
    );
  }
  private lock<T>(work: () => Promise<T>) {
    const next = this.writes.catch(() => {}).then(work);
    this.writes = next;
    return next;
  }
  async list(library: string): Promise<KnowledgeFolder[]> {
    try {
      const value = JSON.parse(await readFile(this.path(library), "utf8"));
      if (
        !Array.isArray(value) ||
        value.some(
          (item) =>
            !item ||
            typeof item.id !== "string" ||
            typeof item.name !== "string" ||
            typeof item.parentId !== "string",
        )
      )
        throw new Error("文件夹目录无法读取");
      return value;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }
  private parent(folders: KnowledgeFolder[], parentId: string) {
    if (parentId && !folders.some((folder) => folder.id === parentId))
      throw new Error("目标文件夹不存在");
  }
  private name(
    folders: KnowledgeFolder[],
    name: string,
    parentId: string,
    exclude = "",
  ) {
    const value = name.trim();
    if (!value || value.length > 80 || /[\\/\x00-\x1f]/u.test(value))
      throw new Error("请输入有效的文件夹名称");
    if (
      folders.some(
        (folder) =>
          folder.id !== exclude &&
          folder.parentId === parentId &&
          folder.name.toLocaleLowerCase() === value.toLocaleLowerCase(),
      )
    )
      throw new Error("此目录已有同名文件夹");
    return value;
  }
  private async save(library: string, folders: KnowledgeFolder[]) {
    const path = this.path(library),
      temporary = path + "." + randomUUID() + ".tmp";
    await mkdir(dirname(path), { recursive: true });
    try {
      await writeFile(temporary, JSON.stringify(folders), "utf8");
      await rename(temporary, path);
    } catch (error) {
      await unlink(temporary).catch(() => {});
      throw error;
    }
  }
  create(library: string, name: string, parentId = "") {
    return this.lock(async () => {
      const folders = await this.list(library);
      this.parent(folders, parentId);
      const item = {
        id: randomUUID(),
        name: this.name(folders, name, parentId),
        parentId,
      };
      await this.save(library, [...folders, item]);
      return item;
    });
  }
  rename(library: string, id: string, name: string) {
    return this.lock(async () => {
      const folders = await this.list(library),
        folder = folders.find((item) => item.id === id);
      if (!folder) throw new Error("文件夹不存在");
      folder.name = this.name(folders, name, folder.parentId, id);
      await this.save(library, folders);
    });
  }
  move(library: string, id: string, parentId: string) {
    return this.lock(async () => {
      const folders = await this.list(library),
        folder = folders.find((item) => item.id === id);
      if (!folder) throw new Error("文件夹不存在");
      this.parent(folders, parentId);
      if (folderDescendants(folders, id).has(parentId))
        throw new Error("不能将文件夹移入自身或子目录");
      this.name(folders, folder.name, parentId, id);
      folder.parentId = parentId;
      await this.save(library, folders);
    });
  }
  remove(library: string, id: string) {
    return this.lock(async () => {
      const folders = await this.list(library);
      if (!folders.some((folder) => folder.id === id))
        throw new Error("文件夹不存在");
      const ids = folderDescendants(folders, id);
      await this.save(
        library,
        folders.filter((folder) => !ids.has(folder.id)),
      );
    });
  }
}
