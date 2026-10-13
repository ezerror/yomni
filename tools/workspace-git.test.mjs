import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  discoverRepositories,
  inspectRepository,
  pushRepository,
} from "./workspace-git.mjs";

function git(directory, ...args) {
  return execFileSync("git", ["-C", directory, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "modera-workspace-git-"));
  const remote = join(root, "remote.git");
  const repository = join(root, "modera");
  mkdirSync(remote);
  mkdirSync(repository);
  git(remote, "init", "--bare");
  git(repository, "init", "-b", "main");
  git(repository, "config", "user.name", "Workspace Git Test");
  git(repository, "config", "user.email", "workspace-test@example.invalid");
  git(repository, "commit", "--allow-empty", "-m", "initial");
  git(repository, "remote", "add", "origin", remote);
  git(repository, "push", "-u", "origin", "main");
  return { root, remote, repository };
}

test("discovers only workspace repositories, including empty plugin repositories", async () => {
  const { root, repository } = fixture();
  const plugin = join(root, "plugins", "plugin-empty");
  mkdirSync(plugin, { recursive: true });
  git(plugin, "init");
  mkdirSync(join(root, "plugins", "not-a-plugin"));
  assert.deepEqual(
    await discoverRepositories(root),
    [repository, plugin].sort(),
  );
  assert.equal(
    (await pushRepository(plugin)).outcome,
    "skipped (empty repository)",
  );
});

test("pushes committed current branch and verifies remote HEAD", async () => {
  const { repository, remote } = fixture();
  git(repository, "commit", "--allow-empty", "-m", "pending");
  assert.equal((await inspectRepository(repository)).ahead, 1);
  assert.equal(
    (await pushRepository(repository)).outcome,
    "pushed 1 commit(s)",
  );
  assert.equal(
    git(remote, "rev-parse", "main"),
    git(repository, "rev-parse", "HEAD"),
  );
  assert.equal((await pushRepository(repository)).outcome, "up to date");
});

test("rejects uncommitted changes without publishing pending commits", async () => {
  const { repository, remote } = fixture();
  const before = git(remote, "rev-parse", "main");
  git(repository, "commit", "--allow-empty", "-m", "pending");
  writeFileSync(join(repository, "pending.txt"), "not committed");
  await assert.rejects(pushRepository(repository), /Uncommitted changes/);
  assert.equal(git(remote, "rev-parse", "main"), before);
});

test("refreshes remote state and rejects divergence without overwriting remote", async () => {
  const { root, repository, remote } = fixture();
  const other = join(root, "other");
  git(root, "clone", "--branch", "main", remote, other);
  git(other, "config", "user.name", "Other Test");
  git(other, "config", "user.email", "other@example.invalid");
  git(other, "commit", "--allow-empty", "-m", "remote change");
  git(other, "push");
  const before = git(remote, "rev-parse", "main");
  git(repository, "commit", "--allow-empty", "-m", "local change");
  await assert.rejects(pushRepository(repository), /Remote is ahead/);
  assert.equal(git(remote, "rev-parse", "main"), before);
});

test("rejects detached HEAD and missing remote upstream", async () => {
  const { repository } = fixture();
  git(repository, "checkout", "--detach");
  await assert.rejects(pushRepository(repository), /Detached HEAD/);
  git(repository, "checkout", "main");
  git(repository, "branch", "--unset-upstream");
  await assert.rejects(pushRepository(repository), /No remote upstream/);
});
