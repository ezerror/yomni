import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** A conversation chooses its own retrieval scope; no session ID is shown in UI. */
export class SelectionStore {
  private writes: Promise<unknown> = Promise.resolve();
  constructor(private readonly root: string) {}
  private path(project: string, session: string) {
    return join(this.root, "selections", `${createHash("sha256").update(JSON.stringify([project, session])).digest("hex")}.json`);
  }
  async get(project: string, session: string) {
    if (!session) return "all";
    try {
      const value: unknown = JSON.parse(await readFile(this.path(project, session), "utf8"));
      if (typeof value !== "string") throw new Error("知识库选择无法读取");
      return value;
    } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return "all"; throw error; }
  }
  async set(project: string, session: string, value: string) {
    if (!session) throw new Error("请先打开对话");
    const operation = this.writes.catch(() => {}).then(async () => {
      const dir = join(this.root, "selections"), path = this.path(project, session), tmp = `${path}.${randomUUID()}.tmp`;
      await mkdir(dir, { recursive: true });
      try { await writeFile(tmp, JSON.stringify(value), "utf8"); await rename(tmp, path); }
      catch (error) { await unlink(tmp).catch(() => {}); throw error; }
    });
    this.writes = operation;
    await operation;
  }
}
