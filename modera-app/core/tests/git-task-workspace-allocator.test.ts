import { execFile } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { afterEach, expect, test, vi } from "vitest";
import { gitTaskWorkspaceAllocator } from "../apps/desktop/src/main/services/git-task-workspace-allocator";

const exec = promisify(execFile);
// Real Git subprocesses and binary worktree copies exceed the unit-test budget
// when the full suite also performs archive and TypeScript compilation work.
vi.setConfig({ testTimeout: 15_000 });
const roots: string[] = [];
afterEach(async () => {
  for (const path of roots.splice(0))
    await rm(path, { recursive: true, force: true });
});

test("a task receives a named local branch at the committed project without local changes", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-worktree-test-"));
  roots.push(root);
  const source = join(root, "source");
  await mkdir(source);
  const git = (...args: string[]) => exec("git", ["-C", source, ...args]);
  await git("init", "-q");
  await git("config", "user.name", "Test");
  await git("config", "user.email", "test@example.invalid");
  await writeFile(join(source, "file.txt"), "committed");
  await writeFile(join(source, ".gitignore"), "cache.tmp\n");
  await git("add", "file.txt", ".gitignore");
  await git("commit", "-qm", "seed");
  await writeFile(join(source, "file.txt"), "local edit");
  const allocator = gitTaskWorkspaceAllocator(join(root, "tasks"), (id) =>
    id === "project" ? source : undefined,
  );
  expect(await allocator.available("project")).toBe(true);
  expect(await allocator.available("other")).toBe(false);
  const workspace = await allocator.allocate({
    projectId: "project",
    owner: "modera.worktree",
    taskId: "one",
    workbenchId: "modera.worktree.session",
    checkout: "branch" as const,
  });
  expect(await readFile(join(workspace.path, "file.txt"), "utf8")).toBe(
    "committed",
  );
  expect(await readFile(join(source, "file.txt"), "utf8")).toBe("local edit");
  const branch = await exec("git", [
    "-C",
    workspace.path,
    "branch",
    "--show-current",
  ]);
  expect(branch.stdout.trim()).toMatch(/^modera\/task-[0-9a-f]{24}$/);
  expect(workspace.branch).toBe(branch.stdout.trim());
  const mainBranch = await git("branch", "--show-current");
  expect(mainBranch.stdout.trim()).not.toBe(branch.stdout.trim());
  const second = await allocator.allocate({
    projectId: "project",
    owner: "modera.worktree",
    taskId: "two",
    workbenchId: "modera.worktree.session",
    checkout: "branch" as const,
  });
  const secondBranch = await exec("git", [
    "-C",
    second.path,
    "branch",
    "--show-current",
  ]);
  expect(secondBranch.stdout.trim()).toMatch(/^modera\/task-[0-9a-f]{24}$/);
  expect(secondBranch.stdout.trim()).not.toBe(branch.stdout.trim());
  if (!allocator.release) throw new Error("Task release is unavailable");
  const request = {
    projectId: "project",
    owner: "modera.worktree",
    taskId: "one",
    workbenchId: "modera.worktree.session",
    checkout: "branch" as const,
  };
  await expect(
    allocator.release({ ...request, owner: "another.plugin" }, workspace),
  ).rejects.toThrow("does not belong");
  await writeFile(join(workspace.path, "cache.tmp"), "ignored data");
  await expect(allocator.release(request, workspace)).rejects.toThrow(
    "local or ignored files",
  );
  await rm(join(workspace.path, "cache.tmp"));
  await writeFile(join(workspace.path, "untracked.txt"), "keep me");
  await expect(allocator.release(request, workspace)).rejects.toThrow(
    "local or ignored files",
  );
  expect(await readFile(join(workspace.path, "untracked.txt"), "utf8")).toBe(
    "keep me",
  );
  await rm(join(workspace.path, "untracked.txt"));
  const released = await allocator.release(request, workspace);
  expect(released.branch).toBe(branch.stdout.trim());
  expect(
    await stat(workspace.path).then(
      () => true,
      () => false,
    ),
  ).toBe(false);
  expect(
    (
      await git("show-ref", "--verify", `refs/heads/${released.branch}`)
    ).stdout.trim(),
  ).toContain(released.branch);
  expect(await readFile(join(source, "file.txt"), "utf8")).toBe("local edit");
});

test("a task can pin an existing project commit as its worktree starting point", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-worktree-base-test-"));
  roots.push(root);
  const source = join(root, "source");
  await mkdir(source);
  const git = (...args: string[]) => exec("git", ["-C", source, ...args]);
  await git("init", "-q");
  await git("config", "user.name", "Test");
  await git("config", "user.email", "test@example.invalid");
  await writeFile(join(source, "file.txt"), "first");
  await git("add", "file.txt");
  await git("commit", "-qm", "first");
  const first = (await git("rev-parse", "HEAD")).stdout.trim();
  await writeFile(join(source, "file.txt"), "second");
  await git("add", "file.txt");
  await git("commit", "-qm", "second");
  const allocator = gitTaskWorkspaceAllocator(join(root, "tasks"), (id) =>
    id === "project" ? source : undefined,
  );
  const request = {
    projectId: "project",
    owner: "modera.worktree",
    taskId: "old-base",
    workbenchId: "modera.worktree.session",
    checkout: "branch" as const,
  };
  await expect(
    allocator.allocate({ ...request, baseCommit: "not-a-commit" }),
  ).rejects.toThrow("Invalid task base commit");
  await expect(
    allocator.allocate({ ...request, baseCommit: "0".repeat(40) }),
  ).rejects.toThrow();
  const workspace = await allocator.allocate({ ...request, baseCommit: first });
  expect(await readFile(join(workspace.path, "file.txt"), "utf8")).toBe(
    "first",
  );
  expect(
    (
      await exec("git", ["-C", workspace.path, "rev-parse", "HEAD"])
    ).stdout.trim(),
  ).toBe(first);
});

async function detachedFixture() {
  const root = await mkdtemp(join(tmpdir(), "modera-detached-"));
  roots.push(root);
  const source = join(root, "source");
  await mkdir(source);
  const git = async (...args: string[]) =>
    (await exec("git", ["-C", source, ...args])).stdout.trim();
  await git("init", "-b", "main");
  await git("config", "user.name", "Test");
  await git("config", "user.email", "test@example.invalid");
  await writeFile(join(source, "file.txt"), "base\n");
  await writeFile(join(source, "delete.txt"), "delete\n");
  await writeFile(join(source, ".gitignore"), "ignored\n");
  await git("add", ".");
  await git("commit", "-qm", "seed");
  const allocator = gitTaskWorkspaceAllocator(
    join(root, "tasks"),
    () => source,
  );
  const request = {
    projectId: "p",
    owner: "plugin",
    taskId: "one",
    workbenchId: "plugin.session",
    checkout: "detached" as const,
    baseBranch: "main",
    baseCommit: await git("rev-parse", "HEAD"),
  };
  return { source, git, allocator, request };
}
test("detached checkout preserves staged and unstaged binary/deletion/untracked changes without touching source", async () => {
  const f = await detachedFixture();
  await writeFile(join(f.source, "file.txt"), "staged\n");
  await f.git("add", "file.txt");
  await writeFile(join(f.source, "file.txt"), "working\n");
  await rm(join(f.source, "delete.txt"));
  await writeFile(join(f.source, "binary.dat"), Buffer.from([0, 255, 17]));
  await f.git("add", "binary.dat");
  await writeFile(join(f.source, "binary.dat"), Buffer.from([0, 128, 99]));
  await writeFile(join(f.source, "untracked.txt"), "new");
  await writeFile(join(f.source, "ignored"), "private");
  const before = await f.git("status", "--porcelain=v1");
  const workspace = await f.allocator.allocate({
    ...f.request,
    includeLocalChanges: true,
  });
  const at = async (...args: string[]) =>
    (await exec("git", ["-C", workspace.path, ...args])).stdout.trim();
  expect(await at("branch", "--show-current")).toBe("");
  expect(workspace.branch).toBeUndefined();
  expect(await at("show", ":file.txt")).toBe("staged");
  expect(await readFile(join(workspace.path, "file.txt"), "utf8")).toBe(
    "working\n",
  );
  expect(await readFile(join(workspace.path, "binary.dat"))).toEqual(
    Buffer.from([0, 128, 99]),
  );
  expect(
    await stat(join(workspace.path, "delete.txt")).then(
      () => true,
      () => false,
    ),
  ).toBe(false);
  expect(await readFile(join(workspace.path, "untracked.txt"), "utf8")).toBe(
    "new",
  );
  expect(
    await stat(join(workspace.path, "ignored")).then(
      () => true,
      () => false,
    ),
  ).toBe(false);
  expect(await f.git("status", "--porcelain=v1")).toBe(before);
  expect(await at("status", "--porcelain=v1")).toBe(before);
  expect(await f.git("branch", "--show-current")).toBe("main");
});
test("detached commits cannot be archived until retained; branch creation preserves changes and rejects duplicates", async () => {
  const f = await detachedFixture(),
    workspace = await f.allocator.allocate(f.request);
  await writeFile(join(workspace.path, "file.txt"), "task");
  await exec("git", ["-C", workspace.path, "add", "."]);
  await exec("git", ["-C", workspace.path, "commit", "-qm", "task"]);
  await expect(f.allocator.release!(f.request, workspace)).rejects.toThrow(
    "create a branch",
  );
  await writeFile(join(workspace.path, "untracked"), "keep");
  const updated = await f.allocator.createBranch!(
    f.request,
    workspace,
    "modera/test",
  );
  expect(updated.branch).toBe("modera/test");
  expect(await readFile(join(workspace.path, "untracked"), "utf8")).toBe(
    "keep",
  );
  await expect(
    f.allocator.createBranch!(f.request, updated, "main"),
  ).rejects.toThrow();
  await expect(f.allocator.release!(f.request, updated)).rejects.toThrow(
    "local or ignored files",
  );
  await rm(join(workspace.path, "untracked"));
  expect(await f.allocator.release!(f.request, updated)).toEqual({
    branch: "modera/test",
  });
  expect(await f.git("branch", "--show-current")).toBe("main");
  expect(await f.git("show", "modera/test:file.txt")).toBe("task");
});
test("local changes reject a non-current starting commit; clean detached base may be released", async () => {
  const f = await detachedFixture();
  await writeFile(join(f.source, "file.txt"), "second");
  await f.git("add", ".");
  await f.git("commit", "-qm", "second");
  await expect(
    f.allocator.allocate({ ...f.request, includeLocalChanges: true }),
  ).rejects.toThrow("current branch HEAD");
  const workspace = await f.allocator.allocate(f.request);
  expect(await f.allocator.release!(f.request, workspace)).toEqual({});
});
