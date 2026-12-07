import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rename, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import lockfile from "proper-lockfile";
import { simpleGit } from "simple-git";
import { WorktreeError, WorktreeManager, checkedInput, parseWorktrees } from "../src/worktrees";

async function fixture(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), "yomni-worktrees-test-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const repo = join(root, "仓库 space");
  await mkdir(join(repo, "app"), { recursive: true }); await mkdir(join(repo, "docs"));
  await writeFile(join(repo, "app", "main.txt"), "base\n");
  await writeFile(join(repo, "docs", "readme.txt"), "docs\n");
  await writeFile(join(repo, ".gitignore"), "cache/\n");
  const git = simpleGit(repo);
  await git.init(); await git.addConfig("core.autocrlf", "false"); await git.addConfig("user.name", "Worktree Test"); await git.addConfig("user.email", "test@example.invalid");
  await git.add("."); await git.commit("fixture"); await git.branch(["alternative"]);
  return { root, repo, git, manager: new WorktreeManager(join(root, "state"), join(root, "profile", "worktrees")) };
}

async function registryPath(root: string) {
  const state = join(root, "state");
  const directories = await readdir(state);
  assert.equal(directories.length, 1);
  return join(state, directories[0]!, "worktrees.json");
}

test("preserves repository paths with trailing Unicode whitespace and stores visible worktree titles", async (t) => {
  const { root, repo, manager } = await fixture(t);
  const workspace = join(root, "repository\u00a0");
  await rename(repo, workspace);
  assert.equal(await manager.repositoryIdentity(workspace, new AbortController().signal), join(workspace, ".git"));

  const created = await manager.create(workspace, {
    name: "Rene\u0301e / Review \u202eexe.txt",
    ref: "HEAD",
    branch: "unicode-title",
    mode: "full",
  });
  assert.equal(created.name, "Renée / Review exe.txt");
  assert.ok((await manager.list(workspace)).entries.some(({ id, name }) => id === created.id && name === created.name));
});

for (const [description, examples] of [
  ["accepts non-ASCII titles", [["中文", "中文"], ["日本語 テスト", "日本語 テスト"], ["café-déjà", "café-déjà"], ["Привет мир", "Привет мир"]]],
  ["keeps vowel signs and viramas", [["हिन्दी परीक्षण", "हिन्दी परीक्षण"], ["ที่นี่ ทดสอบ", "ที่นี่ ทดสอบ"]]],
  ["composes decomposed titles", [["Rene\u0301e", "Renée"], ["Tie\u0302\u0301ng Vie\u0323\u0302t", "Tiếng Việt"], ["\u0995\u09c7\u09be\u09a8", "\u0995\u09cb\u09a8"]]],
  ["preserves variation selectors and combining marks", [["Fix\ufe0f login", "Fix\ufe0f login"], ["a\u034fb", "a\u034fb"]]],
] as const) {
  test(`ORCA worktree title ${description}`, () => {
    for (const [name, expected] of examples) {
      assert.equal(checkedInput({ name, ref: "HEAD", mode: "full" }).name, expected);
    }
  });
}

test("ORCA worktree title rejects an overlong run of combining marks", () => {
  assert.throws(() => checkedInput({ name: `a${"\u0301".repeat(100)}b`, ref: "HEAD", mode: "full" }), WorktreeError);
});

for (const [description, examples] of [
  ["rejects drive-qualified entries", ["C:\\Windows\\Temp", "C:/Windows/Temp", "  d:\\payload  ", "C:payload", "c:"]],
  ["rejects empty and parent entries", ["", "   ", "../secrets", "safe/../../escape", "..\\escape", "foo\\..\\..\\escape", ".", "./"]],
  ["rejects a drive designator after a dot segment", ["./C:payload", ".\\C:payload"]],
] as const) {
  test(`ORCA sparse worktree ${description}`, () => {
    for (const directory of examples) {
      assert.throws(() => checkedInput({ name: "Worktree", ref: "HEAD", mode: "sparse", directories: [directory] }), WorktreeError);
    }
  });
}

test("ORCA worktree refs preserve a trailing no-break space", async (t) => {
  const { repo, git, manager } = await fixture(t);
  const source = "topic\u00a0";
  const target = "worktree\u00a0";
  await git.raw(["switch", "-c", source]);
  const head = (await git.raw(["rev-parse", "HEAD"])).trim();

  assert.equal(await manager.currentBranch(repo), source);
  assert.ok((await manager.listBranches(repo)).branches.includes(source));

  const created = await manager.create(repo, {
    name: "Preserve Git refs",
    ref: source,
    branch: target,
    mode: "full",
  });
  assert.equal(created.base, head);
  assert.equal(await manager.currentBranch(created.path), target);
  assert.equal(
    (await manager.list(repo)).entries.find(({ id }) => id === created.id)?.branch,
    target,
  );
});

// ORCA: src/main/git/worktrees/catalog/created-worktree-path-identity.test.ts.
for (const useRelativePaths of [false, true]) {
  test(`matches the Git registration after using a case-aliased root (useRelativePaths=${useRelativePaths})`, async (t) => {
    const { root, repo, git, manager } = await fixture(t);
    const actualRoot = join(root, "My-Repo");
    const requestedRoot = join(root, "my-repo");
    await mkdir(actualRoot);
    try {
      await readdir(requestedRoot);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      t.skip("The fixture volume treats different path casing as distinct directories");
      return;
    }
    await git.addConfig("worktree.useRelativePaths", String(useRelativePaths));
    const created = await manager.create(
      repo,
      { name: "Path identity", ref: "HEAD", branch: "my-task", mode: "full" },
      undefined,
      undefined,
      async () => requestedRoot,
    );

    const reportedPath = (await git.raw(["worktree", "list", "--porcelain", "-z"]))
      .split("\0")
      .filter((field) => field.startsWith("worktree "))
      .at(1)
      ?.slice("worktree ".length);
    assert.ok(reportedPath, "Git registered a secondary worktree");
    assert.equal(created.path, resolve(reportedPath));
    const restarted = new WorktreeManager(join(root, "state"), join(root, "profile", "worktrees"));
    const registered = (await restarted.list(repo)).entries.find(({ id }) => id === created.id);
    assert.equal(registered?.path, reportedPath);
  });
}

// ORCA: src/main/git/worktrees/removal/worktree-removal-real-git.test.ts.
for (const queued of [false, true]) {
  test(`ORCA removal refuses a replaced checkout (queued=${queued})`, async (t) => {
    const { root, repo, git, manager } = await fixture(t);
    const created = await manager.create(repo, {
      name: "Original worktree", ref: "HEAD", branch: "feature", mode: "full",
    });
    const before = await simpleGit(created.path).revparse(["HEAD"]);
    const replace = async () => {
      await git.raw(["worktree", "remove", "--", created.path]);
      await git.raw(["worktree", "add", "--", created.path, "feature"]);
    };

    if (queued) {
      const acquire = lockfile.lock.bind(lockfile);
      const release = await acquire(dirname(await registryPath(root)));
      let attempted!: () => void;
      const entered = new Promise<void>((resolve) => {
        attempted = resolve;
      });
      t.mock.method(lockfile, "lock", (...args: Parameters<typeof acquire>) => {
        const waiting = acquire(...args);
        attempted();
        return waiting;
      });
      const removal = assert.rejects(manager.remove(repo, created.id), /已被替换/);
      try {
        await Promise.race([
          entered,
          removal.then(() => assert.fail("Removal settled before attempting the repository lock")),
        ]);
        await replace();
      } finally {
        await release();
        await removal;
      }
    } else {
      await replace();
      await assert.rejects(manager.remove(repo, created.id), /已被替换/);
    }

    assert.equal(await readFile(join(created.path, "app", "main.txt"), "utf8"), "base\n");
    assert.equal(await simpleGit(created.path).revparse(["HEAD"]), before);
    const { entries } = await manager.list(repo);
    assert.ok(entries.some((entry) => resolve(entry.path) === resolve(created.path)));
  });
}

for (const reverted of [false, true]) {
  test(`ORCA removal preserves unique commits with no net file changes (reverted=${reverted})`, async (t) => {
    const { repo, git, manager } = await fixture(t);
    const created = await manager.create(repo, {
      name: "Feature", ref: "HEAD", branch: "feature", mode: "full",
    });
    const checkout = simpleGit(created.path);
    if (reverted) {
      await writeFile(join(created.path, "app", "main.txt"), "temporary change\n");
      await checkout.raw(["commit", "-qam", "Change the file"]);
      await checkout.raw(["revert", "--no-edit", "HEAD"]);
    } else {
      await checkout.raw(["commit", "--allow-empty", "-qm", "Empty commit"]);
    }
    const head = await checkout.revparse(["HEAD"]);
    assert.notEqual(head, await git.revparse(["HEAD"]));
    assert.equal(await git.raw(["diff", "HEAD", head, "--"]), "");

    await manager.remove(repo, created.id);

    await assert.rejects(readdir(created.path), { code: "ENOENT" });
    const { entries } = await manager.list(repo);
    assert.ok(entries.every((entry) => resolve(entry.path) !== resolve(created.path)));
    assert.equal(await git.revparse(["refs/heads/feature"]), head);
  });
}

// ORCA: src/main/workspaces/removal/worktree-removal-safety.test.ts.
for (const nested of [false, true]) {
  test(`ORCA removal distinguishes nested worktrees from sibling paths (nested=${nested})`, async (t) => {
    const { repo, git, manager } = await fixture(t);
    const created = await manager.create(repo, {
      name: "Parent", ref: "HEAD", branch: "parent", mode: "full",
    });
    const other = nested ? join(created.path, "..child") : `${created.path}-copy`;
    await git.raw(["worktree", "add", "-b", "child", "--", other]);

    if (nested) {
      await assert.rejects(manager.remove(repo, created.id), /改动|工作树/);
      assert.equal(await readFile(join(created.path, "app", "main.txt"), "utf8"), "base\n");
    } else {
      await manager.remove(repo, created.id);
      await assert.rejects(readdir(created.path), { code: "ENOENT" });
    }
    const { entries } = await manager.list(repo);
    assert.ok(entries.some((entry) => resolve(entry.path) === resolve(other)));
    assert.equal(await readFile(join(other, "app", "main.txt"), "utf8"), "base\n");
  });
}

const replacementLayouts = [
  "standalone .git directory",
  "gitdir outside the owner",
  ".git copied from another checkout",
  "missing Git admin backlink",
  "separate gitdir beside the owner",
  "separate gitdir under worktrees",
] as const;

for (const layout of replacementLayouts) {
  test(`ORCA removal protects a replacement with ${layout}`, async (t) => {
    const { root, repo, git, manager } = await fixture(t);
    const item = await manager.create(repo, {
      name: "Candidate", ref: "HEAD", branch: "candidate", mode: "full",
    });
    const marker = join(item.path, ".git");
    const admin = await simpleGit(item.path).revparse(["--absolute-git-dir"]);
    const branch = await git.revparse(["refs/heads/candidate"]);
    const registry = await registryPath(root);
    const previousRegistry = await readFile(registry, "utf8");
    const linkedOwner = join(root, "linked-owner");
    await git.raw(["worktree", "add", "--detach", "--", linkedOwner]);

    if (layout === "missing Git admin backlink") {
      await rename(join(admin, "gitdir"), join(root, "saved-backlink"));
    } else {
      await rename(marker, join(root, "saved-marker"));
      switch (layout) {
        case "standalone .git directory":
          await git.raw(["init", "--quiet", item.path]);
          break;
        case "gitdir outside the owner": {
          const outside = join(root, "other");
          await git.raw(["init", "--quiet", outside]);
          await writeFile(marker, `gitdir: ${join(outside, ".git")}\n`);
          break;
        }
        case ".git copied from another checkout":
          await writeFile(marker, await readFile(join(linkedOwner, ".git")));
          break;
        case "separate gitdir beside the owner":
        case "separate gitdir under worktrees": {
          const separate = layout === "separate gitdir beside the owner"
            ? join(root, "separate.git")
            : join(dirname(admin), "separate.git");
          await git.raw(["init", "--quiet", `--separate-git-dir=${separate}`, item.path]);
          break;
        }
      }
    }

    await assert.rejects(manager.remove(linkedOwner, item.id), WorktreeError);
    assert.equal(await readFile(join(item.path, "app", "main.txt"), "utf8"), "base\n");
    assert.ok(await stat(marker));
    assert.equal(await git.revparse(["refs/heads/candidate"]), branch);
    assert.equal(await readFile(registry, "utf8"), previousRegistry);
  });
}

test("ORCA removal checks a reciprocal Git registration without a Yomni owner record", async (t) => {
  const { root, repo, git, manager } = await fixture(t);
  const path = join(root, "..orphan");
  await git.raw(["worktree", "add", "-b", "orphan", "--", path]);
  const entry = (await manager.list(repo)).entries.find((row) => resolve(row.path) === resolve(path));
  assert.ok(entry);
  const marker = join(path, ".git");
  const admin = await simpleGit(path).revparse(["--absolute-git-dir"]);
  assert.equal(resolve((await readFile(join(admin, "gitdir"), "utf8")).trim()), resolve(marker));

  await assert.rejects(manager.remove(repo, entry.id), WorktreeError);
  assert.equal(await readFile(join(path, "app", "main.txt"), "utf8"), "base\n");
  assert.ok(await stat(marker));
  assert.equal(await git.revparse(["refs/heads/orphan"]), await git.revparse(["HEAD"]));
});

test("ORCA removal handles a squash-merged checkout and makes branch retention explicit", async (t) => {
  const { repo, git, manager } = await fixture(t);
  const created = await manager.create(repo, {
    name: "Squash merge", ref: "HEAD", branch: "feature", mode: "full",
  });
  const checkout = simpleGit(created.path);
  await writeFile(join(created.path, "app", "main.txt"), "feature\n");
  await checkout.raw(["commit", "-qam", "Apply feature"]);
  const head = await checkout.revparse(["HEAD"]);
  await git.raw(["merge", "--squash", "feature"]);
  await git.raw(["commit", "-qm", "Squash feature"]);
  assert.equal(await git.raw(["diff", "HEAD", head, "--"]), "");

  assert.deepEqual(await manager.remove(repo, created.id), { removed: true, branchRetained: true });
  await assert.rejects(readdir(created.path), { code: "ENOENT" });
  assert.equal(await git.revparse(["refs/heads/feature"]), head);
});

test("ORCA removal preserves a clean checkout with a submodule-only commit", async (t) => {
  const { root, repo, git, manager } = await fixture(t);
  const origin = join(root, "vendor-source");
  await mkdir(origin);
  const upstream = simpleGit(origin);
  await upstream.init();
  await upstream.raw(["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "Upstream"]);
  execFileSync("git", ["-c", "protocol.file.allow=always", "submodule", "add", "-q", origin, "vendor"], { cwd: repo, windowsHide: true });
  await git.raw(["commit", "-qm", "Add vendor"]);
  const created = await manager.create(repo, {
    name: "With vendor", ref: "HEAD", branch: "with-vendor", mode: "full",
  });
  const checkout = simpleGit(created.path);
  execFileSync("git", ["-c", "protocol.file.allow=always", "submodule", "update", "--init", "-q"], { cwd: created.path, windowsHide: true });
  const vendor = simpleGit(join(created.path, "vendor"));
  await vendor.raw(["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "Local only"]);
  const head = await vendor.revparse(["HEAD"]);
  await checkout.raw(["commit", "-qam", "Record vendor commit"]);
  assert.equal(await checkout.raw(["status", "--porcelain"]), "");

  await assert.rejects(manager.remove(repo, created.id), /submodule/i);
  assert.ok((await manager.list(repo)).entries.some(({ id }) => id === created.id));
  assert.equal(await vendor.revparse(["HEAD"]), head);
  assert.equal((await vendor.raw(["cat-file", "-t", head])).trim(), "commit");
});

test("ORCA removal refuses a dirty checkout with a gitlink beyond ten MiB of index records", async (t) => {
  const { repo, manager } = await fixture(t);
  const created = await manager.create(repo, {
    name: "Large index", ref: "HEAD", branch: "large-index", mode: "full",
  });
  const checkout = simpleGit(created.path);
  const blob = await checkout.revparse(["HEAD:app/main.txt"]);
  const head = await checkout.revparse(["HEAD"]);
  const entries = Array.from({ length: 48_000 }, (_, index) =>
    `100644 ${blob}\t${"nested-directory/".repeat(12)}file-${index}.txt\n`,
  );
  entries.push(`160000 ${head}\tzz-vendor\n`);
  execFileSync("git", ["update-index", "--index-info"], {
    cwd: created.path, input: entries.join(""), windowsHide: true,
  });
  const vendorPath = join(created.path, "zz-vendor");
  await mkdir(vendorPath);
  const vendor = simpleGit(vendorPath);
  await vendor.init();
  await vendor.raw(["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "Vendor"]);
  const indexed = await checkout.raw(["ls-files", "--stage", "-z"]);
  assert.ok(Buffer.byteLength(indexed) > 10 * 1024 * 1024);
  assert.ok(indexed.endsWith(`160000 ${head} 0\tzz-vendor\0`));

  await assert.rejects(manager.remove(repo, created.id), /工作树中有改动/);
  assert.ok((await manager.list(repo)).entries.some(({ id }) => id === created.id));
  assert.equal(await readFile(join(created.path, "app", "main.txt"), "utf8"), "base\n");
  assert.equal(await checkout.revparse(["HEAD"]), head);
});

test("ORCA removal retains files and branch when Git's registration has a malformed backlink", async (t) => {
  const { repo, git, manager } = await fixture(t);
  const created = await manager.create(repo, {
    name: "Malformed registration", ref: "HEAD", branch: "invalid-registration", mode: "full",
  });
  const checkout = simpleGit(created.path);
  const head = await checkout.revparse(["HEAD"]);
  const admin = await checkout.revparse(["--absolute-git-dir"]);
  const marker = join(created.path, ".git");
  const original = await readFile(marker, "utf8");
  await writeFile(join(admin, "gitdir"), `${marker.replaceAll("\\", "/")}/.git\n`);
  await writeFile(join(created.path, "untracked.txt"), "keep this work\n");

  await assert.rejects(manager.remove(repo, created.id));
  assert.equal(await readFile(marker, "utf8"), original);
  assert.equal(await readFile(join(created.path, "untracked.txt"), "utf8"), "keep this work\n");
  assert.equal(await git.revparse(["refs/heads/invalid-registration"]), head);
  assert.ok((await readdir(admin)).includes("gitdir"));
});

test("first conversation can create an orphan worktree before the repository's first commit", async t => {
  const root = await mkdtemp(join(tmpdir(), "yomni-worktrees-unborn-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const repo = join(root, "repo");
  await mkdir(repo);
  const git = simpleGit(repo);
  await git.init(["-b", "master"]);
  const manager = new WorktreeManager(join(root, "state"), join(root, "profile", "worktrees"));
  assert.equal(await manager.currentBranch(repo), "master");
  assert.deepEqual((await manager.listBranches(repo)).branches, []);
  const item = await manager.create(repo, { name: "首次对话", ref: "HEAD", mode: "full" });
  assert.equal(item.state, "ready");
  assert.deepEqual(await readdir(item.path), [".git"]);
  assert.match((await simpleGit(item.path).raw(["branch", "--show-current"])).trim(), /^yomni\//);
  await manager.remove(repo, item.id);
  await assert.rejects(git.revparse(["--verify", "HEAD"]));
});

test("full creation shares objects, persists metadata, isolates changes and preserves branch on remove", async t => {
  const { repo, git, manager, root } = await fixture(t);
  const before = await git.revparse(["HEAD"]);
  const item = await manager.create(repo, { name: "功能 中文", ref: "HEAD", branch: "feature/中文", mode: "full", workers: 4 });
  assert.equal(item.state, "ready"); assert.ok(item.timing!.checkoutMs > 0);
  assert.equal(item.path, join(root, "profile", "worktrees", item.id, "仓库 space"));
  assert.equal(resolve(item.path, (await simpleGit(item.path).raw(["rev-parse", "--git-common-dir"])).trim()), join(repo, ".git"));
  assert.equal(await readFile(join(item.path, "app/main.txt"), "utf8"), "base\n");
  const restarted = new WorktreeManager(join(root, "state"), join(root, "profile", "worktrees"));
  assert.equal((await restarted.list(repo)).entries.find(e => e.id === item.id)?.name, "功能 中文");
  await writeFile(join(item.path, "app/main.txt"), "changed");
  await assert.rejects(manager.checkout(repo, item.id, "alternative", false), /未提交/);
  await assert.rejects(manager.remove(repo, item.id), /改动/);
  assert.equal(await readFile(join(repo, "app/main.txt"), "utf8"), "base\n");
  await simpleGit(item.path).checkout(["--", "app/main.txt"]);
  await manager.checkout(repo, item.id, "alternative", false);
  await manager.remove(repo, item.id);
  assert.ok((await git.branch()).all.includes("feature/中文"));
  assert.equal(await git.revparse(["HEAD"]), before);
  assert.equal((await git.status()).isClean(), true);
});

test("progress survives a branch change and restart but stays off a worktree recreated at the same path, HEAD and branch", async (t) => {
  const { repo, git, manager, root } = await fixture(t);
  const project = "progress-project";
  const progress = {
    status: "in-review",
    note: "Review the original instance",
  } as const;
  const item = await manager.create(repo, {
    name: "Tracked worktree",
    ref: "HEAD",
    branch: "checkpoint",
    mode: "full",
  });
  await manager.updateProgress(repo, project, item.id, progress);
  await manager.checkout(repo, item.id, "alternative", false);

  const restarted = new WorktreeManager(
    join(root, "state"),
    join(root, "profile", "worktrees"),
  );
  const list = async () => (await restarted.list(repo, undefined, project)).entries;
  const original = (await list()).find((entry) => entry.id === item.id);
  assert.ok(original);
  assert.equal(original.branch, "alternative");
  assert.deepEqual(original.progress, progress);
  const adminPath = await simpleGit(item.path).revparse(["--absolute-git-dir"]);
  const registry = await registryPath(root);
  const originalRegistry = await readFile(registry, "utf8");

  await git.raw(["worktree", "remove", "--", item.path]);
  await git.raw(["worktree", "add", "--", item.path, "alternative"]);
  const replacement = (await list()).find(
    (entry) => resolve(entry.path) === resolve(item.path),
  );
  assert.ok(replacement);
  assert.equal(replacement.head, original.head);
  assert.equal(replacement.branch, original.branch);
  assert.equal(await simpleGit(item.path).revparse(["--absolute-git-dir"]), adminPath);
  assert.equal(replacement.progress, undefined);
  await assert.rejects(
    restarted.updateProgress(repo, project, item.id, {
      status: "completed",
      note: "Stale write",
    }),
    /identity|progress/i,
  );
  assert.equal(await readFile(registry, "utf8"), originalRegistry);
  assert.equal((await git.status()).isClean(), true);
});

test("identity-less legacy progress stays in storage without attaching to its recorded path", async (t) => {
  const { repo, manager, root } = await fixture(t);
  const item = await manager.create(repo, {
    name: "Legacy worktree",
    ref: "HEAD",
    mode: "full",
  });
  const project = "legacy-project";
  await manager.updateProgress(repo, project, item.id, {
    status: "in-progress",
    note: "Keep the legacy note",
  });
  const registry = await registryPath(root);
  const stored = JSON.parse(await readFile(registry, "utf8")) as {
    progressInstances?: Record<string, string>;
  };
  const markerPath = await simpleGit(item.path).revparse([
    "--path-format=absolute",
    "--git-path",
    "yomni-progress-instance",
  ]);
  const marker = await readFile(markerPath, "utf8");
  assert.equal(stored.progressInstances?.[item.id], marker.trim());
  // Keep the admin marker to ensure a legacy record cannot adopt it from the path.
  delete stored.progressInstances;
  const legacyRegistry = JSON.stringify(stored, null, 2);
  await writeFile(registry, legacyRegistry);

  const restarted = new WorktreeManager(
    join(root, "state"),
    join(root, "profile", "worktrees"),
  );
  const legacy = (await restarted.list(repo, undefined, project)).entries.find(
    (value) => resolve(value.path) === resolve(item.path),
  );
  assert.ok(legacy);
  assert.equal(legacy.progress, undefined);
  await assert.rejects(
    restarted.updateProgress(repo, project, item.id, {
      status: "completed",
      note: "Unverified legacy write",
    }),
    /identity|progress/i,
  );
  assert.equal(await readFile(registry, "utf8"), legacyRegistry);
  assert.equal(await readFile(markerPath, "utf8"), marker);
  assert.equal(await readFile(join(item.path, "app", "main.txt"), "utf8"), "base\n");
});

test("deferred creation writes no files; later checkout is complete", async t => {
  const { repo, manager } = await fixture(t);
  const item = await manager.create(repo, { name: "later", ref: "HEAD", mode: "deferred" });
  assert.equal(item.state, "pending"); assert.deepEqual(await readdir(item.path), [".git"]);
  await manager.materialize(repo, item.id);
  assert.equal(await readFile(join(item.path, "app/main.txt"), "utf8"), "base\n");
  await manager.remove(repo, item.id);
});
test("pending worktree can be removed, but never overwrites newly created files", async t => {
  const { repo, manager } = await fixture(t);
  const item = await manager.create(repo, { name: "later", ref: "HEAD", mode: "deferred" });
  await manager.remove(repo, item.id);
  const other = await manager.create(repo, { name: "other", ref: "HEAD", mode: "deferred" });
  await writeFile(join(other.path, "keep.txt"), "user content");
  await assert.rejects(manager.materialize(repo, other.id), /已有文件/);
  assert.equal(await readFile(join(other.path, "keep.txt"), "utf8"), "user content");
});
test("sparse checkout includes selected directory and root files only", async t => {
  const { repo, manager } = await fixture(t);
  const item = await manager.create(repo, { name: "sparse", ref: "HEAD", mode: "sparse", directories: ["app"] });
  assert.equal(await readFile(join(item.path, "app/main.txt"), "utf8"), "base\n");
  await assert.rejects(readFile(join(item.path, "docs/readme.txt")), { code: "ENOENT" });
  assert.ok((await readdir(item.path)).includes(".gitignore"));
  await manager.checkout(repo, item.id, "alternative", false);
  await assert.rejects(readFile(join(item.path, "docs/readme.txt")), { code: "ENOENT" });
  await manager.remove(repo, item.id);
});
test("rejects duplicate branch, foreign tree, primary tree and ignored file removal", async t => {
  const { repo, manager, git, root } = await fixture(t);
  const primary = (await manager.list(repo)).entries[0]!;
  await assert.rejects(manager.remove(repo, primary.id), /只能操作/);
  const foreignPath = join(root, "foreign");
  await git.raw(["worktree", "add", "--detach", foreignPath, "HEAD"]);
  const foreign = (await manager.list(repo)).entries.find(entry => resolve(entry.path) === resolve(foreignPath))!;
  await assert.rejects(manager.remove(repo, foreign.id), /只能操作/);
  const item = await manager.create(repo, { name: "mine", ref: "HEAD", mode: "full", branch: "mine" });
  await assert.rejects(manager.create(repo, { name: "dup", ref: "HEAD", mode: "full", branch: "mine" }));
  await mkdir(join(item.path, "cache")); await writeFile(join(item.path, "cache", "data"), "precious");
  await assert.rejects(manager.remove(repo, item.id), /忽略文件/);
  assert.equal(await readFile(join(item.path, "cache", "data"), "utf8"), "precious");
});
test("concurrent operations serialize registry writes and pre-cancelled creation is inert", async t => {
  const { repo, manager } = await fixture(t);
  const signal = AbortSignal.abort();
  await assert.rejects(manager.create(repo, { name: "cancel", ref: "HEAD", mode: "full" }, signal));
  const items = await Promise.all([1, 2, 3].map(i => manager.create(repo, { name: String(i), ref: "HEAD", mode: "full" })));
  assert.equal((await manager.list(repo)).entries.filter(e => e.managed).length, 3);
  for (const item of items) await manager.remove(repo, item.id);
});
test("NUL porcelain preserves Unicode/space paths and validation rejects escaping sparse paths", () => {
  const result = parseWorktrees("worktree C:/repo space/中文\0HEAD abc\0branch refs/heads/feature/x\0\0worktree C:/next\0HEAD def\0detached\0locked reason\0\0");
  assert.equal(result[0]?.path, "C:/repo space/中文"); assert.equal(result[1]?.locked, true);
  assert.throws(() => checkedInput({ name: "x", ref: "HEAD", mode: "sparse", directories: ["../outside"] }));
});
