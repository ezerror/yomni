import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { afterEach, expect, test } from "vitest";
import { gitTaskWorkspaceAllocator } from "../apps/desktop/src/main/services/git-task-workspace-allocator";

const exec = promisify(execFile);
const roots: string[] = [];
afterEach(async () => { for (const path of roots.splice(0)) await rm(path, { recursive: true, force: true }); });

test("a task receives a detached checkout of the committed project without local changes", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-worktree-test-"));
  roots.push(root);
  const source = join(root, "source");
  await mkdir(source);
  const git = (...args: string[]) => exec("git", ["-C", source, ...args]);
  await git("init", "-q");
  await git("config", "user.name", "Test");
  await git("config", "user.email", "test@example.invalid");
  await writeFile(join(source, "file.txt"), "committed");
  await git("add", "file.txt");
  await git("commit", "-qm", "seed");
  await writeFile(join(source, "file.txt"), "local edit");
  const allocator = gitTaskWorkspaceAllocator(join(root, "tasks"), id => id === "project" ? source : undefined);
  expect(await allocator.available("project")).toBe(true);
  expect(await allocator.available("other")).toBe(false);
  const workspace = await allocator.allocate({ projectId: "project", owner: "modera.worktree", taskId: "one", workbenchId: "modera.worktree.workbench" });
  expect(await readFile(join(workspace.path, "file.txt"), "utf8")).toBe("committed");
  expect(await readFile(join(source, "file.txt"), "utf8")).toBe("local edit");
  const branch = await exec("git", ["-C", workspace.path, "branch", "--show-current"]);
  expect(branch.stdout.trim()).toBe("");
});
