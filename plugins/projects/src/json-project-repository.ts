import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { ProjectCatalogState, ProjectRepository } from "./project-service";

const stateSchema = z
  .object({
    activeId: z.string().min(1).max(80),
    items: z.array(
      z
        .object({
          id: z.string().min(1).max(80),
          name: z.string().min(1).max(80),
          path: z.string().min(1).max(4096),
          resourceId: z.string().min(1).max(200),
          source: z.enum(["builtin", "local", "ssh"]),
        })
        .strict(),
    ),
    pendingPluginCleanupIds: z.array(z.string().min(1).max(80)).optional(),
  })
  .strict()
  .superRefine((state, context) => {
    const ids = new Set(state.items.map((item) => item.id));
    const resources = new Set(state.items.map((item) => item.resourceId));
    if (
      ids.size !== state.items.length ||
      resources.size !== state.items.length ||
      !ids.has(state.activeId) ||
      !state.items.some(
        (item) => item.id === "default" && item.source === "builtin",
      ) ||
      state.items.some(
        (item) => item.id !== "default" && item.source === "builtin",
      )
    )
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Invalid project catalog references",
      });
  });

/** Plugin-private atomic store. Invalid data fails bootstrap instead of appearing empty. */
export class JsonProjectRepository implements ProjectRepository {
  constructor(private readonly file: string) {}

  async load(): Promise<ProjectCatalogState | undefined> {
    try {
      return stateSchema.parse(JSON.parse(await readFile(this.file, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  async save(snapshot: ProjectCatalogState): Promise<void> {
    const value = stateSchema.parse(snapshot);
    await mkdir(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, {
        encoding: "utf8",
        flag: "wx",
      });
      for (let attempt = 0; ; attempt++) {
        try {
          await rename(temporary, this.file);
          return;
        } catch (error) {
          if (
            process.platform !== "win32" ||
            !["EPERM", "EBUSY", "EACCES"].includes(
              (error as NodeJS.ErrnoException).code ?? "",
            ) ||
            attempt >= 9
          )
            throw error;
          await delay(Math.min(200, 20 * 2 ** attempt));
        }
      }
    } finally {
      await unlink(temporary).catch(() => {});
    }
  }
}
