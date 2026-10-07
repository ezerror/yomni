import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, realpath, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { ScheduledWorkspaceAllocator } from "./scheduled-workspace-service";

const exec = promisify(execFile);
const samePath = (left: string, right: string) => resolve(left).toLowerCase() === resolve(right).toLowerCase();
const taskId = (source: string, request: { projectId: string; owner: string; taskId: string }) =>
  createHash("sha256").update(JSON.stringify([resolve(source), request.projectId, request.owner, request.taskId])).digest("hex").slice(0, 24);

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
      if (request.baseCommit && !/^[0-9a-f]{40,64}$/i.test(request.baseCommit)) throw new Error("Invalid task base commit");
      const base = request.baseCommit ?? "HEAD";
      if (request.baseCommit) {
        const verified = await exec("git", ["-C", source, "rev-parse", "--verify", `${base}^{commit}`], { timeout: 10_000 });
        if (verified.stdout.trim().toLowerCase() !== base.toLowerCase()) throw new Error("Task base commit is unavailable in this repository");
      }
      const id = taskId(source, request);
      const path = join(root, id);
      const branch = `modera/task-${id}`;
      await mkdir(root, { recursive: true });
      if (await stat(path).then(() => true, () => false))
        throw new Error("Task worktree path already exists without a saved owner; inspect it before retrying");
      await exec("git", ["-C", source, "worktree", "add", "-b", branch, path, base], { timeout: 120_000 });
      return { kind: "git-worktree", path, branch };
    },
    async release(request, workspace) {
      const source = await repository(request.projectId);
      if (!source || workspace.kind !== "git-worktree") throw new Error("Task worktree is unavailable");
      const id = taskId(source, request);
      const expected = join(root, id);
      if (!samePath(workspace.path, expected)) throw new Error("Task worktree does not belong to this owner and task");
      const path = await realpath(workspace.path);
      const parent = await realpath(root);
      if (!samePath(path, expected) || !samePath(dirname(path), parent))
        throw new Error("Task worktree does not belong to this owner and task");
      const branch = `modera/task-${id}`;
      const [actualBranch, sourceCommon, taskCommon, changed] = await Promise.all([
        exec("git", ["-C", path, "branch", "--show-current"], { timeout: 10_000 }),
        exec("git", ["-C", source, "rev-parse", "--git-common-dir"], { timeout: 10_000 }),
        exec("git", ["-C", path, "rev-parse", "--git-common-dir"], { timeout: 10_000 }),
        exec("git", ["-C", path, "status", "--porcelain=v1", "--ignored", "--untracked-files=all"], { timeout: 10_000, maxBuffer: 65536 }),
      ]);
      const sourceGit = await realpath(resolve(source, sourceCommon.stdout.trim()));
      const taskGit = await realpath(resolve(path, taskCommon.stdout.trim()));
      if (actualBranch.stdout.trim() !== branch || !samePath(sourceGit, taskGit)) throw new Error("Task worktree Git identity has changed");
      if (changed.stdout.trim()) throw new Error("Task worktree has local or ignored files; preserve them before release");
      await exec("git", ["-C", source, "worktree", "remove", path], { timeout: 120_000 });
      return { branch };
    },
  };
}
