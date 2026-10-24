import { readFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import writeFileAtomic from "write-file-atomic";

export interface ComposerWorktreeSettings {
  enabled: boolean;
  ref: string;
}

/** Plugin-owned project preferences for the new-conversation composer. */
export class ComposerSettingsStore {
  private queue = Promise.resolve();
  constructor(private readonly root: string) {}
  private file(projectId: string) {
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(projectId)) throw new Error("Invalid project identity");
    return join(this.root, "composer", `${projectId}.json`);
  }
  async read(projectId: string): Promise<ComposerWorktreeSettings> {
    try {
      const value = JSON.parse(await readFile(this.file(projectId), "utf8"));
      return { enabled: value.enabled === true, ref: typeof value.ref === "string" ? value.ref : "HEAD" };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { enabled: false, ref: "HEAD" };
      throw error;
    }
  }
  update(projectId: string, patch: Partial<ComposerWorktreeSettings>): Promise<ComposerWorktreeSettings> {
    const task = this.queue.then(async () => {
      const next = { ...(await this.read(projectId)), ...patch };
      await mkdir(join(this.root, "composer"), { recursive: true });
      await writeFileAtomic(this.file(projectId), JSON.stringify(next));
      return next;
    });
    this.queue = task.then(() => undefined, () => undefined);
    return task;
  }
}
