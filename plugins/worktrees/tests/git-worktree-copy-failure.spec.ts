import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  readdir,
  rm,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, test, vi } from "vitest";
const fault = vi.hoisted(() => ({ mode: "", source: "" }));
vi.mock("@anypal/plugin-sdk/workspace-process", async () => {
  const actual =
    await vi.importActual<typeof import("@anypal/plugin-sdk/workspace-process")>(
      "@anypal/plugin-sdk/workspace-process",
    );
  const { promisify } = await import("node:util");
  const wrapper = (...args: any[]) => (actual.execFile as any)(...args);
  Object.defineProperty(wrapper, promisify.custom, {
    value: async (file: string, args: string[], options: any) => {
      if (fault.mode === "apply" && args[2] === "apply")
        throw new Error("Fixture copy failure");
      const result = await new Promise<{ stdout: string; stderr: string }>(
        (resolve, reject) =>
          actual.execFile(file, args, options, (error, stdout, stderr) =>
            error
              ? reject(error)
              : resolve({ stdout: String(stdout), stderr: String(stderr) }),
          ),
      );
      if (
        fault.mode === "change" &&
        args[2] === "worktree" &&
        args[3] === "add"
      ) {
        fault.mode = "";
        await writeFile(join(fault.source, "file"), "external edit");
      }
      return result;
    },
  });
  return { ...actual, execFile: wrapper };
});
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { gitWorktreeBackend } from "../src/git-worktree-backend";
const exec = promisify(execFile),
  roots: string[] = [];
afterEach(async () => {
  fault.mode = "";
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "pal-copy-failure-"));
  roots.push(root);
  const source = join(root, "source"),
    tasks = join(root, "tasks");
  await mkdir(source);
  const git = async (...args: string[]) =>
    (await exec("git", ["-C", source, ...args])).stdout.trim();
  await git("init", "-b", "main");
  await git("config", "user.name", "Test");
  await git("config", "user.email", "test@example.invalid");
  await writeFile(join(source, "file"), "seed");
  await git("add", ".");
  await git("commit", "-qm", "seed");
  await writeFile(join(source, "file"), "local");
  fault.source = source;
  return {
    source,
    tasks,
    git,
    allocator: gitWorktreeBackend(tasks, source, new AbortController().signal),
    request: {
      repositoryResource: "p",
      owner: "plugin",
      key: "task",
      checkout: "detached" as const,
      baseBranch: "main",
      baseCommit: await git("rev-parse", "HEAD"),
      includeLocalChanges: true,
    },
  };
}
test("source changes during allocation abort and clean only the newly created worktree", async () => {
  const f = await fixture();
  fault.mode = "change";
  await expect(f.allocator.allocate(f.request)).rejects.toThrow(
    "state changed",
  );
  expect(await readFile(join(f.source, "file"), "utf8")).toBe("external edit");
  expect(await readdir(f.tasks)).toEqual([]);
  expect(
    (await f.git("worktree", "list", "--porcelain")).match(/worktree /g),
  ).toHaveLength(1);
  expect(await f.git("branch", "--show-current")).toBe("main");
});
test("patch copy failures leave source content and staging untouched and remove the allocated directory", async () => {
  const f = await fixture();
  const before = await f.git("status", "--porcelain=v1");
  fault.mode = "apply";
  await expect(f.allocator.allocate(f.request)).rejects.toThrow("copy failure");
  expect(await readFile(join(f.source, "file"), "utf8")).toBe("local");
  expect(await f.git("status", "--porcelain=v1")).toBe(before);
  expect(await readdir(f.tasks)).toEqual([]);
});
