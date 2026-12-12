import type { PluginContext, ToolContext } from "@yomni/contracts";
import { basename, join, relative } from "@yomni/plugin-sdk/workspace-path";
import { ConversationFoldersClient } from "@yomni/plugin-sdk/workspace-resources";
import { lstat, opendir, realpath } from "./adapters/host";
import { git, repository, selectedPaths } from "./git-backend";

export type ProjectRepository = {
  id: string;
  name: string;
  path?: string;
  kind: "git" | "plain" | "missing";
};
const skip = new Set(["node_modules", "dist", "build", "target"]);
async function findRepo(path: string, signal: AbortSignal) {
  const marker = await lstat(join(path, ".git")).catch(() => undefined);
  if (
    !marker ||
    marker.isSymbolicLink() ||
    (!marker.isFile() && !marker.isDirectory())
  )
    return;
  try {
    await repository({ workspacePath: path, signal });
    return { worktree: marker.isFile() };
  } catch {
    signal.throwIfAborted();
  }
}
async function children(path: string) {
  const names: string[] = [];
  for await (const entry of await opendir(path)) {
    if (
      entry.isDirectory() &&
      !entry.isSymbolicLink() &&
      !entry.name.startsWith(".") &&
      !skip.has(entry.name)
    )
      names.push(entry.name);
  }
  return names.sort((a, b) => a.localeCompare(b));
}
export class ProjectRepositories {
  constructor(private readonly host: Pick<PluginContext, "services">) {}
  private async linked(context: ToolContext) {
    const handle = this.host.services?.conversationFolders;
    if (!handle || !context.sessionId) return [];
    return new ConversationFoldersClient(handle)
      .list(context)
      .catch((error) => {
        context.signal.throwIfAborted();
        if (/unavailable|not bound|permission|disabled/i.test(String(error)))
          return [];
        throw error;
      });
  }
  async list(context: ToolContext): Promise<ProjectRepository[]> {
    if (!context.workspacePath) return [];
    const root = await realpath(context.workspacePath);
    const result: ProjectRepository[] = [];
    const primary = await findRepo(root, context.signal);
    if (primary) {
      let name = basename(root) || root;
      if (primary.worktree) {
        const list = await git(
          root,
          ["worktree", "list", "--porcelain", "-z"],
          context.signal,
        );
        const main = list.split("\0")[0]?.replace(/^worktree /, "");
        if (main) name = basename(main) || name;
      }
      result.push({ id: ".", name, path: root, kind: "git" });
    }
    const directories = await children(root);
    for (let offset = 0; offset < directories.length; offset += 8) {
      context.signal.throwIfAborted();
      const found = await Promise.all(
        directories.slice(offset, offset + 8).map(async (name) => {
          const path = join(root, name);
          if (await findRepo(path, context.signal))
            return [{ id: "dir:" + name, name, path, kind: "git" as const }];
          if (primary) return [];
          const nested: ProjectRepository[] = [];
          for (const child of await children(path).catch(() => [])) {
            const inside = name + "/" + child,
              childPath = join(path, child);
            if (await findRepo(childPath, context.signal))
              nested.push({
                id: "dir:" + inside,
                name: inside,
                path: childPath,
                kind: "git",
              });
          }
          return nested;
        }),
      );
      result.push(...found.flat());
    }
    for (const folder of await this.linked(context)) {
      const path = folder.path;
      if (path && result.some((item) => item.path === path)) continue;
      result.push({
        id: "folder:" + folder.resourceId,
        name: folder.name,
        ...(path ? { path } : {}),
        kind: !path
          ? "missing"
          : (await findRepo(path, context.signal))
            ? "git"
            : "plain",
      });
    }
    return result;
  }
  async resolve(id: string, context: ToolContext) {
    if (!context.workspacePath) throw new Error("Open a project workspace.");
    if (id === ".") return repository(context);
    let path: string | undefined;
    if (id.startsWith("dir:")) {
      const inside = id.slice(4),
        parts = inside.split("/");
      if (
        parts.length > 2 ||
        parts.some(
          (part) =>
            !part ||
            part.includes("\\") ||
            part.startsWith(".") ||
            skip.has(part),
        )
      )
        throw new Error("Choose a discovered repository.");
      selectedPaths([inside], true);
      const root = await realpath(context.workspacePath);
      path = await realpath(join(root, ...parts));
      if (relative(root, path).replaceAll("\\", "/") !== inside)
        throw new Error("The repository location changed.");
    } else if (id.startsWith("folder:")) {
      path = (await this.linked(context)).find(
        (folder) => folder.resourceId === id.slice(7),
      )?.path;
    }
    if (!path) throw new Error("The repository is no longer attached.");
    return repository({ workspacePath: path, signal: context.signal });
  }
}
