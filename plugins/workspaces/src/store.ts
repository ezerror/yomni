import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { WorkspaceResource } from "@anypal/contracts/workspace-resources";

const resourceSchema = z
  .object({
    id: z.string().uuid(),
    path: z.string().min(1).max(4096),
    managed: z.boolean(),
    label: z.string().min(1).max(160).optional(),
    createdAt: z.string().datetime(),
  })
  .strict();
const stateSchema = z
  .object({ version: z.literal(1), resources: z.array(resourceSchema) })
  .strict();

/** This store contains resource records, never live leases or another domain's data. */
export class WorkspaceStore {
  constructor(private readonly file: string) {}
  async load(): Promise<WorkspaceResource[]> {
    try {
      const { resources } = stateSchema.parse(
        JSON.parse(await readFile(this.file, "utf8")),
      );
      if (
        new Set(resources.map((resource) => resource.id)).size !==
        resources.length
      )
        throw new Error("Duplicate workspace resource identity");
      return resources.map(({ label, ...resource }) => ({
        ...resource,
        ...(label === undefined ? {} : { label }),
      }));
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw cause;
    }
  }
  async save(resources: readonly WorkspaceResource[]): Promise<void> {
    const state = stateSchema.parse({ version: 1, resources });
    await mkdir(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, {
        encoding: "utf8",
        flag: "wx",
      });
      for (let attempt = 0; ; attempt++) {
        try {
          await rename(temporary, this.file);
          return;
        } catch (cause) {
          if (
            process.platform !== "win32" ||
            !["EPERM", "EBUSY", "EACCES"].includes(
              (cause as NodeJS.ErrnoException).code ?? "",
            ) ||
            attempt >= 9
          )
            throw cause;
          await delay(Math.min(200, 20 * 2 ** attempt));
        }
      }
    } finally {
      await unlink(temporary).catch(() => {});
    }
  }
}
