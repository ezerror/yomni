import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import type { ScheduledWorkspaceAllocator } from "./scheduled-workspace-service";

const exec = promisify(execFile);

/** Generic host workspace provider. It knows task ownership, never plugin behavior. */
export function gitTaskWorkspaceAllocator(
  root: string,
  projectPath: (projectId: string) => string | undefined,
): ScheduledWorkspaceAllocator {
  const repository = async (projectId: string): Promise<string | undefined> => {
    const path = projectPath(projectId);
    if (!path) return undefined;
    try {
      const { stdout } = await exec("git", ["-C", path, "rev-parse", "--show-toplevel"], { timeout: 10_000 });
      const top = stdout.trim();
      await exec("git", ["-C", top, "rev-parse", "--verify", "HEAD"], { timeout: 10_000 });
      return top;
    } catch { return undefined; }
  };
  return {
    available: async projectId => !!await repository(projectId),
    async allocate(request) {
      const source = await repository(request.projectId);
      if (!source) throw new Error("A Git project with a commit is required for a worktree");
      const key = JSON.stringify([resolve(source), request.projectId, request.owner, request.taskId]);
      const id = createHash("sha256").update(key).digest("hex").slice(0, 24);
      const path = join(root, id);
      const branch = `modera/task-${id}`;
      await mkdir(root, { recursive: true });
      if (await stat(path).then(() => true, () => false))
        throw new Error("Task worktree path already exists without a saved owner; inspect it before retrying");
      await exec("git", ["-C", source, "worktree", "add", "-b", branch, path, "HEAD"], { timeout: 120_000 });
      return { kind: "git-worktree", path };
    },
  };
}
