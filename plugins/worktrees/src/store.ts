import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";

const workspace = z
  .object({
    kind: z.literal("git-worktree"),
    path: z.string().min(1),
    baseCommit: z.string().min(1),
    baseBranch: z.string().optional(),
    checkout: z.enum(["branch", "detached"]),
    branch: z.string().optional(),
    released: z.literal(true).optional(),
  })
  .strict();
const request = z
  .object({
    repositoryResource: z.string().uuid(),
    owner: z.string().min(1),
    key: z.string().min(1),
    checkout: z.enum(["branch", "detached"]),
    baseCommit: z.string().optional(),
    baseBranch: z.string().optional(),
    includeLocalChanges: z.boolean().optional(),
  })
  .strict();
const record = z
  .object({
    id: z.string().uuid(),
    owner: z.string().min(1),
    request,
    workspace,
    root: z.string().min(1).optional(),
    resourceId: z.string().uuid().optional(),
    state: z.enum(["allocating", "active", "archiving", "released"]),
  })
  .strict();
const schema = z
  .object({ version: z.literal(1), records: z.array(record) })
  .strict();
export type WorktreeRecord = z.infer<typeof record>;
export class WorktreeStore {
  private value: z.infer<typeof schema> = { version: 1, records: [] };
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly path: string) {}
  async initialize() {
    const text = await readFile(this.path, "utf8").catch((error: unknown) => {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "ENOENT"
      )
        return undefined;
      throw error;
    });
    if (text !== undefined) this.value = schema.parse(JSON.parse(text));
  }
  records() {
    return structuredClone(this.value.records);
  }
  save(record: WorktreeRecord) {
    const operation = this.queue.then(async () => {
      const value = {
        version: 1 as const,
        records: [
          ...this.value.records.filter((entry) => entry.id !== record.id),
          record,
        ],
      };
      schema.parse(value);
      await mkdir(dirname(this.path), { recursive: true });
      const temporary = `${this.path}.${randomUUID()}.tmp`,
        file = await open(temporary, "wx");
      try {
        await file.writeFile(`${JSON.stringify(value, null, 2)}\n`);
        await file.sync();
      } finally {
        await file.close();
      }
      try {
        await rename(temporary, this.path);
        this.value = structuredClone(value);
      } finally {
        await rm(temporary, { force: true });
      }
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
  flush() {
    return this.queue.then(() => {});
  }
}
