import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

export type LibraryArea = "project" | "shared";
export interface KnowledgeLibrary {
  id: string;
  name: string;
  area: LibraryArea;
  projectId?: string;
  createdAt: string;
}

/** Project-owned libraries and shared libraries use the same explicit ownership model. */
export class LibraryStore {
  private writes: Promise<unknown> = Promise.resolve();
  constructor(private readonly root: string) {}
  private lock<T>(work: () => Promise<T>) {
    const next = this.writes.catch(() => {}).then(work);
    this.writes = next;
    return next;
  }
  private async read(): Promise<KnowledgeLibrary[]> {
    try {
      const data = JSON.parse(
        await readFile(join(this.root, "libraries.json"), "utf8"),
      );
      if (
        !Array.isArray(data) ||
        data.some(
          (item) =>
            !item ||
            typeof item.id !== "string" ||
            typeof item.name !== "string" ||
            !["project", "shared"].includes(item.area),
        )
      )
        throw new Error("知识库目录无法读取");
      return data;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }
  async list(projectId: string) {
    return (await this.read()).filter(
      (item) => item.area === "shared" || item.projectId === projectId,
    );
  }
  async get(projectId: string, id: string) {
    const item = (await this.list(projectId)).find((item) => item.id === id);
    if (!item) throw new Error("知识库不存在，请重新选择");
    return item;
  }
  private name(
    name: string,
    items: KnowledgeLibrary[],
    area: LibraryArea,
    projectId: string,
    exclude = "",
  ) {
    const clean = name.trim();
    if (!clean || clean.length > 80 || /[\x00-\x1f\\/]/u.test(clean))
      throw new Error("请输入有效的知识库名称");
    if (
      items.some(
        (item) =>
          item.id !== exclude &&
          item.area === area &&
          (area === "shared" || item.projectId === projectId) &&
          item.name.toLocaleLowerCase() === clean.toLocaleLowerCase(),
      )
    )
      throw new Error("该分区已有同名知识库");
    return clean;
  }
  private async save(items: KnowledgeLibrary[]) {
    await mkdir(this.root, { recursive: true });
    const path = join(this.root, "libraries.json"),
      temporary = path + "." + randomUUID() + ".tmp";
    try {
      await writeFile(temporary, JSON.stringify(items), "utf8");
      await rename(temporary, path);
    } catch (error) {
      await unlink(temporary).catch(() => {});
      throw error;
    }
  }
  create(projectId: string, area: LibraryArea, name: string) {
    return this.lock(async () => {
      const items = await this.read();
      const item: KnowledgeLibrary = {
        id: "library:" + randomUUID(),
        name: this.name(name, items, area, projectId),
        area,
        ...(area === "project" ? { projectId } : {}),
        createdAt: new Date().toISOString(),
      };
      await this.save([...items, item]);
      return item;
    });
  }
  rename(projectId: string, id: string, name: string) {
    return this.lock(async () => {
      const item = await this.get(projectId, id),
        items = await this.read();
      const next = this.name(name, items, item.area, projectId, id);
      await this.save(
        items.map((value) =>
          value.id === id ? { ...value, name: next } : value,
        ),
      );
    });
  }
  guard<T>(
    projectId: string,
    id: string,
    work: (library: KnowledgeLibrary) => Promise<T>,
  ) {
    return this.lock(async () => work(await this.get(projectId, id)));
  }
  remove(projectId: string, id: string, clear: () => Promise<void>) {
    return this.lock(async () => {
      await this.get(projectId, id);
      await clear();
      await this.save((await this.read()).filter((item) => item.id !== id));
    });
  }
}
