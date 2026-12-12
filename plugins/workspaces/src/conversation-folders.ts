import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { basename } from "@yomni/plugin-sdk/workspace-path";
import type { ServiceCallScope } from "@yomni/contracts";
import type { ConversationFolder } from "@yomni/contracts/workspace-resources";
import type { WorkspaceResources } from "./resources";
import { z } from "zod";

const savedFolders = z.array(
  z.object({ resourceId: z.string().uuid(), name: z.string().min(1) }).strict(),
);

/** Separate session ownership from the global registry. Detaching never removes the directory. */
export class ConversationFolders {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly directory: string,
    private readonly resources: Pick<WorkspaceResources, "resolve">,
  ) {}
  private file(scope: ServiceCallScope) {
    if (!scope.sessionId)
      throw new Error("Open a conversation to manage related folders.");
    return join(
      this.directory,
      createHash("sha256")
        .update(JSON.stringify([scope.projectId ?? null, scope.sessionId]))
        .digest("hex") + ".json",
    );
  }
  private async read(file: string) {
    try {
      return savedFolders.parse(JSON.parse(await readFile(file, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }
  async list(scope: ServiceCallScope): Promise<ConversationFolder[]> {
    const folders = await this.read(this.file(scope));
    return Promise.all(
      folders.map(async (folder) => {
        scope.signal?.throwIfAborted();
        const resource = await this.resources
          .resolve(folder.resourceId, scope.signal)
          .catch(() => undefined);
        scope.signal?.throwIfAborted();
        return resource ? { ...folder, path: resource.path } : folder;
      }),
    );
  }
  update(
    scope: ServiceCallScope,
    resourceId: string,
    add: boolean,
    displayName?: string,
  ) {
    const file = this.file(scope);
    const operation = this.queue.then(async () => {
      scope.signal?.throwIfAborted();
      const values = await this.read(file);
      if (values.some((f) => f.resourceId === resourceId) === add) return;
      let next = values.filter((f) => f.resourceId !== resourceId);
      if (add) {
        const resource = await this.resources.resolve(resourceId, scope.signal);
        next = [
          ...next,
          {
            resourceId,
            name: displayName || basename(resource.path) || resource.path,
          },
        ];
      }
      await mkdir(this.directory, { recursive: true });
      const temp = file + "." + randomUUID();
      try {
        await writeFile(temp, JSON.stringify(next), { flag: "wx" });
        scope.signal?.throwIfAborted();
        await rename(temp, file);
      } finally {
        await unlink(temp).catch(() => {});
      }
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
  forget(scope: ServiceCallScope) {
    const file = this.file(scope);
    const operation = this.queue.then(() =>
      unlink(file).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      }),
    );
    this.queue = operation.catch(() => {});
    return operation;
  }
}
