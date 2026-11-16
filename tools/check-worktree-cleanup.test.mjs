import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  rmdir,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { inspectWorktree } from "./check-worktree-cleanup.mjs";

const script = fileURLToPath(
  new URL("./check-worktree-cleanup.mjs", import.meta.url),
);

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "yomni-worktree-cleanup-"));
  const root = join(directory, "worktree");
  const outside = join(directory, "worktree-other");
  await mkdir(root);
  await mkdir(outside);
  const links = [];
  t.after(async () => {
    for (const link of links.reverse()) await unlink(link);
    await rm(directory, { recursive: true, force: true });
  });
  return {
    directory,
    root,
    outside,
    async link(target, path) {
      await symlink(
        target,
        path,
        process.platform === "win32" ? "junction" : "dir",
      );
      links.push(path);
    },
  };
}

test("blocks nested external junctions without traversing or changing their targets", async (t) => {
  const f = await fixture(t);
  const marker = join(f.outside, "source.txt");
  await writeFile(marker, "keep source intact");
  await mkdir(join(f.root, "artifacts"));
  await f.link(f.outside, join(f.root, "artifacts", "dependencies"));
  const report = await inspectWorktree(f.root);
  assert.equal(report.safe, false);
  assert.equal(report.links.length, 1);
  assert.equal(report.links[0].reason, "external");
  assert.equal(report.directories, 2);
  assert.equal(await readFile(marker, "utf8"), "keep source intact");
});

test("allows links inside the worktree and does not recurse through link cycles", async (t) => {
  const f = await fixture(t);
  await mkdir(join(f.root, "packages"));
  await f.link(f.root, join(f.root, "packages", "loop"));
  const report = await inspectWorktree(f.root);
  assert.equal(report.safe, true);
  assert.equal(report.internalLinks, 1);
  assert.equal(report.directories, 2);
});

test("blocks dangling links rather than treating them as absent", async (t) => {
  const f = await fixture(t);
  await f.link(f.outside, join(f.root, "broken"));
  await rmdir(f.outside);
  const report = await inspectWorktree(f.root);
  assert.equal(report.safe, false);
  assert.equal(report.links[0].reason, "unresolved");
});

test("rejects a linked root and a root beneath a linked parent", async (t) => {
  const f = await fixture(t);
  const alias = join(f.directory, "alias");
  await f.link(f.root, alias);
  await mkdir(join(f.root, "nested"));
  for (const path of [alias, join(alias, "nested")]) {
    const report = await inspectWorktree(path);
    assert.equal(report.safe, false);
    assert.equal(report.errors.length, 1);
    assert.equal(report.directories, 0);
  }
});

test("fails closed for missing roots and file roots", async (t) => {
  const f = await fixture(t);
  const file = join(f.root, "file");
  await writeFile(file, "content");
  for (const path of [join(f.root, "missing"), file]) {
    const report = await inspectWorktree(path);
    assert.equal(report.safe, false);
    assert.equal(report.errors.length, 1);
  }
});

test("classifies a link through an internal alias by its final external target", async (t) => {
  const f = await fixture(t);
  await f.link(f.outside, join(f.root, "outside"));
  await f.link(join(f.root, "outside"), join(f.root, "alias"));
  const report = await inspectWorktree(f.root);
  assert.equal(report.safe, false);
  assert.equal(report.links.length, 2);
});

test("CLI reports machine-readable results and distinct safe, unsafe, and incomplete exits", async (t) => {
  const f = await fixture(t);
  const run = (path) =>
    spawnSync(process.execPath, [script, "--path", path, "--json"], {
      encoding: "utf8",
      windowsHide: true,
    });
  const safe = run(f.root);
  assert.equal(safe.status, 0, safe.stderr);
  assert.equal(JSON.parse(safe.stdout)[0].safe, true);
  await f.link(f.outside, join(f.root, "dependency"));
  const unsafe = run(f.root);
  assert.equal(unsafe.status, 1, unsafe.stderr);
  assert.equal(JSON.parse(unsafe.stdout)[0].links.length, 1);
  assert.equal(run(join(f.root, "missing")).status, 2);
});

test("CLI refuses the primary checkout and ambiguous or incomplete arguments", () => {
  const root = resolve(dirname(script), "..");
  for (const args of [
    [],
    ["--path"],
    ["--all", "--path", root],
    ["--path", root],
    ["--path", join(root, "apps")],
    ["--path", dirname(root)],
  ]) {
    const result = spawnSync(process.execPath, [script, ...args], {
      encoding: "utf8",
      windowsHide: true,
    });
    assert.equal(result.status, 2);
  }
});

test("detects external .git links while skipping regular Git metadata", async (t) => {
  const f = await fixture(t);
  await f.link(f.outside, join(f.root, ".git"));
  const report = await inspectWorktree(f.root);
  assert.equal(report.safe, false);
  assert.equal(report.links.length, 1);
});
