import { randomUUID } from "node:crypto";
import { z } from "zod";
import * as fs from "@anypal/plugin-sdk/workspace-fs";
import { readJson, writeJson } from "../../infrastructure/atomic-json";
export interface FileGrant {
  id: string;
  owner: string;
  fingerprint: string;
  projectId: string;
  path: string;
  write: boolean;
}

/** Exact-package/project directory grants; only host settings may mutate them. */
export class FileGrantStore {
  private grants: FileGrant[] = [];
  private revision = new AbortController();
  private queue = Promise.resolve();
  constructor(
    private readonly file: string,
    private readonly fingerprint: (owner: string) => string | undefined,
  ) {}
  get signal(): AbortSignal {
    return this.revision.signal;
  }
  async initialize() {
    const raw = await readJson<unknown>(this.file, []);
    const parsed = z
      .array(
        z
          .object({
            id: z.string().uuid(),
            owner: z.string(),
            fingerprint: z.string(),
            projectId: z.string(),
            path: z.string().min(1).max(4096),
            write: z.boolean(),
          })
          .strict(),
      )
      .max(1000)
      .safeParse(raw);
    this.grants = parsed.success ? parsed.data : [];
  }
  list(owner: string, projectId: string) {
    return this.grants
      .filter(
        (g) =>
          g.owner === owner &&
          g.projectId === projectId &&
          g.fingerprint === this.fingerprint(owner),
      )
      .map((g) => ({ ...g }));
  }
  async add(owner: string, projectId: string, path: string, write: boolean) {
    const fingerprint = this.fingerprint(owner);
    if (!fingerprint) throw new Error("Plugin unavailable");
    const canonical = await fs.realpath(path);
    if (!(await fs.stat(canonical)).isDirectory())
      throw new Error("Select a directory");
    await this.mutate(() => {
      this.grants.push({
        id: randomUUID(),
        owner,
        projectId,
        path: canonical,
        write,
        fingerprint,
      });
    });
  }
  async remove(owner: string, id: string) {
    await this.mutate(() => {
      this.grants = this.grants.filter((g) => g.owner !== owner || g.id !== id);
    });
  }
  private mutate(change: () => void): Promise<void> {
    const task = this.queue.then(async () => {
      const previous = this.grants;
      this.grants = this.grants.map((g) => ({ ...g }));
      change();
      try {
        await writeJson(this.file, this.grants);
      } catch (error) {
        this.grants = previous;
        throw error;
      }
      this.revision.abort(new Error("File grants changed"));
      this.revision = new AbortController();
    });
    this.queue = task.catch(() => {});
    return task;
  }
}
