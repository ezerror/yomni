import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  commit,
  readGit,
  switchBranch,
  syncGit,
  parseStatus,
  parseNumstat,
  processOutput,
  type GitRunner,
} from "../src/git";
import { ScriptStore } from "../src/scripts";
const exec = promisify(execFile);
async function repository(t: {
  after: (cleanup: () => Promise<void>) => void;
}) {
  const root = await mkdtemp(join(tmpdir(), "yomni-project-actions-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git: GitRunner = async (args) =>
    (await exec("git", args, { cwd: root, windowsHide: true })).stdout;
  await git(["init", "-b", "main"]);
  await git(["config", "user.name", "Yomni Test"]);
  await git(["config", "user.email", "test@example.invalid"]);
  return { root, git };
}
test("unborn repository, first commit and untracked files", async (t) => {
  const { root, git } = await repository(t);
  await writeFile(join(root, "one.txt"), "one\ntwo\n");
  let state = await readGit(git);
  assert.equal(state.branch, "main");
  assert.equal(state.untracked, 1);
  await assert.rejects(commit(git, "first", false, false), /没有已暂存/);
  await commit(git, "first", true, false);
  state = await readGit(git);
  assert.equal(state.files, 0);
  await writeFile(join(root, "one.txt"), "one\nthree\nfour\n");
  state = await readGit(git);
  assert.equal(state.added, 2);
  assert.equal(state.removed, 1);
});
test("dirty checkout is refused without changing branch or files", async (t) => {
  const { root, git } = await repository(t);
  await writeFile(join(root, "file"), "initial\n");
  await commit(git, "initial", true, false);
  await git(["branch", "feature"]);
  await writeFile(join(root, "file"), "working\n");
  await assert.rejects(switchBranch(git, "feature"), /未提交/);
  assert.equal((await readGit(git)).branch, "main");
  assert.equal(await readFile(join(root, "file"), "utf8"), "working\n");
  await commit(git, "working", true, false);
  await switchBranch(git, "feature");
  assert.equal((await readGit(git)).branch, "feature");
});
test("staged-only commit leaves unstaged changes and never stages unrelated files", async (t) => {
  const { root, git } = await repository(t);
  await writeFile(join(root, "first"), "first\n");
  await git(["add", "first"]);
  await writeFile(join(root, "second"), "second\n");
  await commit(git, "first only", false, false);
  assert.equal(
    (await git(["show", "--format=", "--name-only", "HEAD"])).trim(),
    "first",
  );
  assert.equal((await readGit(git)).untracked, 1);
});
test("commit succeeds before rejected push and is not rolled back", async (t) => {
  const { root, git } = await repository(t);
  await writeFile(join(root, "file"), "first\n");
  await commit(git, "initial", true, false);
  const wrapping: GitRunner = (args) => {
    if (args.includes("@{upstream}")) return Promise.resolve("origin/main\n");
    if (args[0] === "push") return Promise.reject(new Error("remote denied"));
    return git(args);
  };
  await writeFile(join(root, "file"), "second\n");
  await assert.rejects(
    commit(wrapping, "second", true, true),
    /本地提交已成功/,
  );
  assert.equal((await git(["log", "-1", "--format=%s"])).trim(), "second");
  assert.equal((await readGit(git)).files, 0);
});
test("rename records consume the old path and binary numstats stay numeric", () => {
  assert.deepEqual(parseStatus("R  new\0old\0?? untracked\0 M modified\0"), {
    files: 3,
    untracked: 1,
    staged: true,
  });
  assert.deepEqual(parseNumstat("3\t2\ttext\n-\t-\timage.png\n"), {
    added: 3,
    removed: 2,
  });
});
test("commit and push reaches the configured local remote", async (t) => {
  const { root, git } = await repository(t);
  const remote = await mkdtemp(join(tmpdir(), "yomni-actions-remote-"));
  t.after(() => rm(remote, { recursive: true, force: true }));
  await exec("git", ["init", "--bare", remote], { windowsHide: true });
  await writeFile(join(root, "file"), "first\n");
  await commit(git, "initial", true, false);
  await git(["remote", "add", "origin", remote]);
  await git(["push", "-u", "origin", "main"]);
  await writeFile(join(root, "file"), "second\n");
  await commit(git, "pushed", true, true);
  assert.equal(
    (
      await exec(
        "git",
        ["--git-dir", remote, "log", "main", "-1", "--format=%s"],
        { windowsHide: true },
      )
    ).stdout.trim(),
    "pushed",
  );
});
test("non-repositories are supported but missing Git is an error", async () => {
  assert.equal(
    (
      await readGit(async () => {
        throw new Error("fatal: not a git repository");
      })
    ).repository,
    false,
  );
  await assert.rejects(
    readGit(async () => {
      throw new Error("spawn git ENOENT");
    }),
    /ENOENT/,
  );
});
test("ORCA Git verifies the fast-forward-only policy against a real divergent remote", async (t) => {
  const { root, git } = await repository(t);
  const remote = join(root, "remote.git");
  await exec("git", ["init", "--bare", remote], { windowsHide: true });
  await git(["commit", "--allow-empty", "-m", "Base"]);
  await git(["remote", "add", "origin", remote]);
  await git(["push", "-u", "origin", "main"]);
  const second = join(root, "second");
  await exec("git", ["clone", "-b", "main", remote, second], {
    windowsHide: true,
  });
  const remoteGit = (args: string[]) =>
    exec("git", args, { cwd: second, windowsHide: true });
  await remoteGit([
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "--allow-empty",
    "-m",
    "Remote only",
  ]);
  await remoteGit(["push"]);
  await git(["commit", "--allow-empty", "-m", "Local only"]);
  const head = await git(["rev-parse", "HEAD"]);
  await assert.rejects(syncGit(git, "pull"), /Not possible to fast-forward/i);
  assert.equal(await git(["rev-parse", "HEAD"]), head);
  assert.match(
    await git(["rev-list", "--left-right", "--count", "HEAD...@{upstream}"]),
    /^1\s+1/,
  );
});
test("process resources release even when output is lost", async () => {
  const calls: string[] = [];
  await assert.rejects(
    processOutput(
      {
        execute: async (id) => {
          calls.push(id);
          if (id.endsWith("start")) return { processId: "one" };
          if (id.endsWith("read")) return { nextCursor: 1, lostOutput: true };
          return {};
        },
      },
      ".",
      "git",
      [],
      new AbortController().signal,
    ),
    /输出过多/,
  );
  assert.equal(calls.at(-1), "yomni.process.release");
});
test("concurrent script edits preserve both entries and isolate projects", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "yomni-scripts-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ScriptStore(root);
  await Promise.all([
    store.update("a", { name: "one", command: "npm test" }),
    store.update("a", { name: "two", command: "npm run dev" }),
  ]);
  assert.equal((await store.read("a")).length, 2);
  assert.deepEqual(await store.read("b"), []);
  const [one] = await store.read("a");
  await store.update("a", {
    id: one.id,
    name: "updated",
    command: "npm run check",
  });
  assert.equal((await store.read("a"))[0].command, "npm run check");
  await store.update("a", { id: one.id, remove: true });
  assert.equal((await store.read("a")).length, 1);
});
