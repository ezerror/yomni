import { lstat, opendir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { Project } from "@yomni/contracts";
import type { ServiceHandle } from "@yomni/contracts/plugin";
import type { WorkspaceStorageUsage } from "@yomni/contracts/storage-usage";

function disappeared(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

async function measureWorkspace(
  root: string,
  signal: AbortSignal,
): Promise<number> {
  if (relative(root, await realpath(root)) !== "")
    throw new Error("The workspace directory resolves through a link");
  const pending = [root];
  let bytes = 0;
  while (pending.length) {
    signal.throwIfAborted();
    const path = pending.pop()!;
    try {
      const info = await lstat(path);
      if (!info.isDirectory()) {
        if (path === root)
          throw new Error("The workspace directory is unavailable");
        continue;
      }
      for await (const entry of await opendir(path)) {
        signal.throwIfAborted();
        if (entry.isSymbolicLink()) continue;
        const fullPath = join(path, entry.name);
        if (entry.isDirectory()) {
          pending.push(fullPath);
          continue;
        }
        const file = await lstat(fullPath).catch((error: unknown) => {
          if (!disappeared(error)) throw error;
        });
        if (file?.isFile()) bytes += file.size;
      }
    } catch (error) {
      if (path === root || !disappeared(error)) throw error;
    }
  }
  return bytes;
}

export async function workspaceStorageUsage(
  catalog: Pick<ServiceHandle, "call"> | undefined,
  projectId: string,
  signal: AbortSignal,
): Promise<WorkspaceStorageUsage> {
  signal.throwIfAborted();
  try {
    const project = (await catalog?.call(
      "get",
      { id: projectId },
      { projectId, signal },
    )) as Project | undefined;
    signal.throwIfAborted();
    if (
      !project ||
      project.id !== projectId ||
      project.source !== "local" ||
      !isAbsolute(project.path)
    )
      return { unavailable: true };
    const bytes = await measureWorkspace(resolve(project.path), signal);
    signal.throwIfAborted();
    return { bytes, measuredAt: Date.now() };
  } catch {
    signal.throwIfAborted();
    return { unavailable: true };
  }
}
