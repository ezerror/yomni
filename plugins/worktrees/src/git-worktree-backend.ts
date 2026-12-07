import { createHash } from "node:crypto";
import { execFile } from "@yomni/plugin-sdk/workspace-process";
import {
  mkdir,
  realpath,
  stat,
  lstat,
  readFile,
  writeFile,
  chmod,
  mkdtemp,
  rm,
} from "@yomni/plugin-sdk/workspace-fs";
import {
  dirname,
  join,
  resolve,
  relative,
  isAbsolute,
  isRemotePath,
} from "@yomni/plugin-sdk/workspace-path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { AsyncLocalStorage } from "node:async_hooks";
import type { GitWorkspace as ScheduledTaskWorkspace } from "./backend";
import type {
  GitWorkspaceRequest as ScheduledWorkspaceRequest,
  GitWorkspaceBackend as ScheduledWorkspaceAllocator,
} from "./backend";
import {
  checkedWorktreeRoot,
  WorktreeRootUnavailable,
} from "./project-worktree-root";
import { gitPathLine, resolveGitMetadataPath, sameWorktreePath } from "./git-paths";

const exec = promisify(execFile);
const operationSignal = new AsyncLocalStorage<AbortSignal>();
const git = async (path: string, ...args: string[]) =>
  (
    await exec("git", ["-C", path, ...args], {
      timeout: 120000,
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
      signal: operationSignal.getStore(),
    })
  ).stdout;
const safeFile = (root: string, name: string) => {
  const path = resolve(root, name),
    rel = relative(root, path);
  if (
    isAbsolute(rel) ||
    rel === ".." ||
    rel.startsWith("../") ||
    rel.startsWith("..\\") ||
    name.split(/[\\/]/).some((part) => part.toLowerCase() === ".git")
  )
    throw new Error("Unsafe worktree file path");
  return path;
};
async function capture(source: string, allocationPath: string) {
  const child = relative(source, allocationPath);
  const pathspec =
    child && !isAbsolute(child) && !child.split(/[\\/]/).includes("..")
      ? ["--", ":(exclude,literal)" + child.replace(/\\/g, "/")]
      : [];
  const head = (await git(source, "rev-parse", "HEAD")).trim();
  const branch = (await git(source, "branch", "--show-current")).replace(/\r?\n$/, "");
  const status = await git(
    source,
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
    ...pathspec,
  );
  const staged = await git(
    source,
    "diff",
    "--cached",
    "--binary",
    "--full-index",
    "--no-ext-diff",
    "--no-textconv",
    "HEAD",
    ...pathspec,
  );
  const unstaged = await git(
    source,
    "diff",
    "--binary",
    "--full-index",
    "--no-ext-diff",
    "--no-textconv",
    ...pathspec,
  );
  const names = (
    await git(
      source,
      "ls-files",
      "--others",
      "--exclude-standard",
      "-z",
      ...pathspec,
    )
  )
    .split("\0")
    .filter(Boolean);
  const files = await Promise.all(
    names.map(async (name) => {
      const path = safeFile(source, name),
        info = await lstat(path);
      if (
        !info.isFile() ||
        info.isSymbolicLink() ||
        !samePath(await realpath(path), path)
      )
        throw new Error(
          "Untracked symlinks and special files cannot be copied",
        );
      return { name, mode: info.mode, data: await readFile(path) };
    }),
  );
  const trackedNames = [
    ...new Set(
      (await git(source, "diff", "--name-only", "-z", ...pathspec))
        .split("\0")
        .concat(
          (
            await git(
              source,
              "diff",
              "--cached",
              "--name-only",
              "-z",
              ...pathspec,
            )
          ).split("\0"),
        )
        .filter(Boolean),
    ),
  ];
  const tracked = [] as { name: string; mode: number; data: Buffer }[];
  for (const name of trackedNames) {
    const path = safeFile(source, name),
      info = await lstat(path).catch((error) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
    if (info?.isFile()) {
      if (!samePath(await realpath(path), path))
        throw new Error("Tracked file crosses a symlink");
      tracked.push({ name, mode: info.mode, data: await readFile(path) });
    }
  }
  const hash = createHash("sha256").update(
    JSON.stringify([head, branch, status, staged, unstaged]),
  );
  for (const file of [...files, ...tracked])
    hash.update(file.name).update(String(file.mode)).update(file.data);
  return {
    head,
    branch,
    staged,
    unstaged,
    files,
    tracked,
    fingerprint: hash.digest("hex"),
  };
}
const samePath = (left: string, right: string) =>
  isRemotePath(left) || isRemotePath(right)
    ? resolve(left) === resolve(right)
    : sameWorktreePath(left, right);
const taskId = (
  source: string,
  request: { repositoryResource: string; owner: string; key: string },
) =>
  createHash("sha256")
    .update(
      JSON.stringify([
        resolve(source),
        request.repositoryResource,
        request.owner,
        request.key,
      ]),
    )
    .digest("hex")
    .slice(0, 24);

/** Git implementation for caller-owned workspace resources. */
export function gitWorktreeBackend(
  configuredRoot: string,
  sourcePath: string,
  signal: AbortSignal,
  savedRoot?: string,
): ScheduledWorkspaceAllocator {
  const rootFor = async (source: string) =>
    isRemotePath(source)
      ? join(
          resolve(
            source,
            gitPathLine(await git(source, "rev-parse", "--git-common-dir")),
          ),
          "yomni-worktrees",
        )
      : (savedRoot ?? configuredRoot);
  const allocationRoot = async (source: string) => {
    const root = await rootFor(source);
    if (savedRoot && !isRemotePath(source)) return checkedWorktreeRoot(root);
    await mkdir(root, { recursive: true });
    return realpath(root);
  };
  const existingRoot = async (source: string) => {
    const root = await realpath(await rootFor(source));
    if (savedRoot && !isRemotePath(source) && !samePath(savedRoot, root))
      throw new WorktreeRootUnavailable();
    return root;
  };
  const repository = async (
    _repositoryResource: string,
  ): Promise<string | undefined> => {
    const path = sourcePath;
    if (!path) return undefined;
    try {
      const { stdout } = await exec(
        "git",
        ["-C", path, "rev-parse", "--show-toplevel"],
        { timeout: 10_000, windowsHide: true, signal },
      );
      const reported = gitPathLine(stdout);
      const top = isRemotePath(path)
        ? resolve(path, reported)
        : resolveGitMetadataPath(path, reported);
      await exec("git", ["-C", top, "rev-parse", "--verify", "HEAD"], {
        timeout: 10_000,
        windowsHide: true,
        signal,
      });
      return await realpath(top);
    } catch {
      signal.throwIfAborted();
      return undefined;
    }
  };
  const verify = async (
    request: ScheduledWorkspaceRequest,
    workspace: ScheduledTaskWorkspace,
  ) => {
    const source = await repository(request.repositoryResource);
    if (!source || workspace.released)
      throw new Error("Task worktree is unavailable");
    const root = await existingRoot(source);
    const expected = join(root, taskId(source, request)),
      path = await realpath(workspace.path);
    if (!samePath(path, expected) || !samePath(dirname(path), root))
      throw new Error("Task worktree does not belong to this owner and task");
    const common = async (cwd: string) =>
      realpath(
        resolve(cwd, (await git(cwd, "rev-parse", "--git-common-dir")).trim()),
      );
    if (!samePath(await common(source), await common(path)))
      throw new Error("Task worktree Git identity has changed");
    if (
      !(await git(source, "worktree", "list", "--porcelain", "-z"))
        .split("\0")
        .some(
          (item) =>
            item.startsWith("worktree ") &&
            samePath(resolve(source, item.slice(9)), path),
        )
    )
      throw new Error("Task worktree is no longer registered");
    return { source, path };
  };
  const inspect: NonNullable<ScheduledWorkspaceAllocator["inspect"]> = async (
    request,
    workspace,
  ) => {
    const { path } = await verify(request, workspace);
    const head = (await git(path, "rev-parse", "HEAD")).trim();
    const branch = (await git(path, "branch", "--show-current")).replace(/\r?\n$/, "");
    const changes = (
      await git(path, "status", "--short", "--untracked-files=all")
    ).trim();
    return { head, ...(branch ? { branch } : {}), changes, dirty: !!changes };
  };
  const backend: ScheduledWorkspaceAllocator = {
    available: async (repositoryResource) =>
      !!(await repository(repositoryResource)),
    async prepare(request) {
      const source = await repository(request.repositoryResource);
      if (!source)
        throw new Error(
          "Choose a registered Git repository containing a commit",
        );
      const root = await allocationRoot(source);
      const base = (
        await git(
          source,
          "rev-parse",
          "--verify",
          `${request.baseCommit ?? "HEAD"}^{commit}`,
        )
      ).trim();
      const branch = `yomni/task-${taskId(source, request)}`;
      return {
        kind: "git-worktree",
        path: join(root, taskId(source, request)),
        baseCommit: base,
        ...(request.baseBranch ? { baseBranch: request.baseBranch } : {}),
        checkout: request.checkout,
        ...(request.checkout === "branch" ? { branch } : {}),
      };
    },
    inspect,
    async isReleased(request, workspace) {
      const source = await repository(request.repositoryResource);
      if (!source)
        throw new Error(
          "Choose the original Git repository before recovering this release",
        );
      const root = await existingRoot(source),
        expected = join(root, taskId(source, request));
      if (!samePath(resolve(workspace.path), expected))
        throw new Error("Worktree recovery path does not belong to this owner");
      const exists = await stat(expected).then(
        () => true,
        (error: unknown) => {
          if (
            error &&
            typeof error === "object" &&
            "code" in error &&
            error.code === "ENOENT"
          )
            return false;
          throw error;
        },
      );
      if (exists) return false;
      return !(await git(source, "worktree", "list", "--porcelain", "-z"))
        .split("\0")
        .some(
          (item) =>
            item.startsWith("worktree ") &&
            samePath(resolve(source, item.slice(9)), expected),
        );
    },
    async allocate(request) {
      const source = await repository(request.repositoryResource);
      if (!source)
        throw new Error(
          "A Git project with a commit is required for a worktree",
        );
      if (request.checkout !== "branch" && request.checkout !== "detached")
        throw new Error("Explicit worktree checkout mode is required");
      if (request.baseCommit && !/^[0-9a-f]{40,64}$/i.test(request.baseCommit))
        throw new Error("Invalid task base commit");
      const base = (
        await git(
          source,
          "rev-parse",
          "--verify",
          `${request.baseCommit ?? "HEAD"}^{commit}`,
        )
      ).trim();
      if (
        request.baseCommit &&
        base.toLowerCase() !== request.baseCommit.toLowerCase()
      )
        throw new Error("Task base commit is unavailable in this repository");
      const root = await allocationRoot(source);
      const path = join(root, taskId(source, request)),
        branch = `yomni/task-${taskId(source, request)}`;
      const snapshot = request.includeLocalChanges
        ? await capture(source, path)
        : undefined;
      if (
        snapshot &&
        (!snapshot.branch ||
          snapshot.head !== base ||
          snapshot.branch !== request.baseBranch)
      )
        throw new Error(
          "Local changes require the current branch HEAD as the starting commit",
        );
      if (
        await lstat(path).then(
          () => true,
          (error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return false;
            throw error;
          },
        )
      )
        throw new Error(
          "Task worktree path already exists without a saved owner; inspect it before retrying",
        );
      await git(
        source,
        "worktree",
        "add",
        ...(request.checkout === "detached" ? ["--detach"] : ["-b", branch]),
        path,
        base,
      );
      try {
        if (snapshot) {
          const temporary = await mkdtemp(
            join(
              isRemotePath(source) ? root : tmpdir(),
              "yomni-worktree-patch-",
            ),
          );
          try {
            for (const [name, patch, indexed] of [
              ["index", snapshot.staged, true],
              ["working", snapshot.unstaged, false],
            ] as const) {
              if (!patch) continue;
              const file = join(temporary, `${name}.patch`);
              await writeFile(file, patch);
              await git(
                path,
                "apply",
                ...(indexed ? ["--index"] : []),
                "--binary",
                "--whitespace=nowarn",
                file,
              );
            }
            for (const file of snapshot.files) {
              const target = safeFile(path, file.name);
              await mkdir(dirname(target), { recursive: true });
              if (!samePath(await realpath(dirname(target)), dirname(target)))
                throw new Error("Worktree file crosses a symlink");
              await writeFile(target, file.data, { flag: "wx" });
              await chmod(target, file.mode);
            }
            // git apply may use checkout line endings; retain exact working-file bytes.
            for (const file of snapshot.tracked) {
              const target = safeFile(path, file.name);
              if (
                (await lstat(target)).isSymbolicLink() ||
                !samePath(await realpath(target), target)
              )
                throw new Error("Tracked target crosses a symlink");
              await writeFile(target, file.data);
              await chmod(target, file.mode);
            }
            if (
              (await capture(source, path)).fingerprint !== snapshot.fingerprint
            )
              throw new Error(
                "Project state changed while copying local changes; retry",
              );
          } finally {
            const cleanupRoot = isRemotePath(source) ? root : tmpdir();
            const cleanupPath = resolve(temporary),
              cleanupRelative = relative(resolve(cleanupRoot), cleanupPath);
            if (
              !cleanupRelative ||
              cleanupRelative.startsWith("..") ||
              isAbsolute(cleanupRelative)
            )
              throw new Error("Unsafe worktree patch cleanup path");
            await rm(cleanupPath, { recursive: true, force: true });
          }
        }
        return {
          kind: "git-worktree",
          path,
          baseCommit: base,
          ...(request.baseBranch ? { baseBranch: request.baseBranch } : {}),
          checkout: request.checkout,
          ...(request.checkout === "branch" ? { branch } : {}),
        };
      } catch (error) {
        // This path was just created from the host-owned root and task identity.
        await git(source, "worktree", "remove", "--force", path);
        if (request.checkout === "branch")
          await git(source, "branch", "-D", branch);
        throw error;
      }
    },
    async createBranch(request, workspace, name) {
      const { path } = await verify(request, workspace);
      if (!name || name.startsWith("-") || name.length > 200)
        throw new Error("Invalid branch name");
      await git(path, "check-ref-format", "--branch", name);
      await git(path, "switch", "-c", name);
      return { ...workspace, checkout: "branch", branch: name };
    },
    async release(request, workspace) {
      const { source, path } = await verify(request, workspace);
      if (
        (
          await git(
            path,
            "status",
            "--porcelain=v1",
            "--ignored",
            "--untracked-files=all",
          )
        ).trim()
      )
        throw new Error(
          "Task worktree has local or ignored files; preserve them before release",
        );
      const status = await inspect(request, workspace);
      if (
        !status.branch &&
        status.head !== workspace.baseCommit &&
        !(
          await git(
            path,
            "for-each-ref",
            `--contains=${status.head}`,
            "--format=%(refname)",
            "refs/heads",
          )
        ).trim()
      )
        throw new Error(
          "Detached commits are not retained by a local branch; create a branch before archiving",
        );
      await git(source, "worktree", "remove", path);
      return status.branch ? { branch: status.branch } : {};
    },
  };
  return Object.fromEntries(
    Object.entries(backend).map(([name, action]) => [
      name,
      (...args: unknown[]) =>
        operationSignal.run(signal, () =>
          (action as (...values: unknown[]) => unknown)(...args),
        ),
    ]),
  ) as unknown as ScheduledWorkspaceAllocator;
}
