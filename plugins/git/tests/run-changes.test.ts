import { vi } from "vitest";
vi.mock("../src/adapters/host", async () => ({
  ...(await import("./workspace-fixture")).workspaceFixture,
  withCommands: (_commands: unknown, operation: () => Promise<unknown>) =>
    operation(),
}));
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as host from "../src/adapters/host";
import { ReviewCommands } from "../src/commands/review";
import type { PluginCommandExecution, ServiceHandle } from "@yomni/plugin-sdk";
import { WorkspaceChangeReview } from "../src/run-changes";
import { filterReviewFiles } from "../ui/review-file-filter";

let root: string, workspace: string, storage: string;
const signal = () => new AbortController().signal;
const git = (...args: string[]) =>
  execFileSync("git", args, {
    cwd: workspace,
    windowsHide: true,
    encoding: "utf8",
  });
const context = () => ({
  workspacePath: workspace,
  projectId: "project",
  sessionId: "session",
  runId: "run",
  signal: signal(),
});
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "yomni-turn-changes-"));
  workspace = join(root, "repo");
  storage = join(root, "data");
  await mkdir(workspace);
  git("init", "-q");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  git("config", "core.autocrlf", "false");
  await writeFile(join(workspace, "file.ts"), "const value = 1;\n");
  await writeFile(join(workspace, "keep.txt"), "keep\n");
  git("add", ".");
  git("commit", "-qm", "baseline");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it("reads new files once per overview and never reuses them on the next request", async () => {
  const commands = new ReviewCommands(new WorkspaceChangeReview(storage));
  const path = "new.ts";
  const target = join(workspace, path);
  const load = () => commands.load({ path }, { request: {}, context: context() } as PluginCommandExecution);
  const read = vi.spyOn(host, "readFile");
  try {
    for (const text of ["one", "two"]) {
      await writeFile(target, text);
      read.mockClear();
      const result = await load();
      expect(result.selected?.after).toBe(text);
      expect(result.overview?.find(file => file.path === path)?.after).toBe(text);
      expect(read.mock.calls.filter(([file]) => file === target)).toHaveLength(1);
    }
  } finally {
    read.mockRestore();
  }
});

it("reads new working content and new HEAD across restored panels", async () => {
  const changes = new WorkspaceChangeReview(storage);
  const commands = new ReviewCommands(changes);
  const load = () => commands.load({ path: "file.ts" }, {
    request: {}, context: context(),
  } as unknown as PluginCommandExecution);
  const write = (n: number) => writeFile(join(workspace, "file.ts"), String(n));
  await write(2);
  expect((await load()).selected?.after).toBe("2");
  await write(3);
  expect((await load()).selected?.after).toBe("3");
  git("commit", "-qam", "next");
  await write(4);
  expect((await load()).selected).toMatchObject({ before: "3", after: "4" });
});

it("keeps exact, empty, oversized and binary bases separate in a small overview", async () => {
  const unusual = process.platform === "win32" ? "[x] 文件.txt" : "[x] 文件\tname\nfile.txt";
  const files = [unusual, "empty.txt", "large.txt", "binary.dat", "max.txt"];
  const max = "a".repeat(1024 * 1024);
  const bases = ["first\nsecond", "", max + "k", Buffer.from([0, 97, 10, 0]), max];
  for (const [i, path] of files.entries()) await writeFile(join(workspace, path), bases[i]!);
  git("add", ".");
  git("commit", "-qm", "varied bases");
  for (const path of files) await writeFile(join(workspace, path), "changed");
  const commands = new ReviewCommands(new WorkspaceChangeReview(storage));
  const load = () => commands.load({}, { context: context(), request: {} } as PluginCommandExecution);
  const first = await load();
  const byName = new Map(first.overview?.map(file => [file.path, file]));
  expect(byName.get(unusual)).toMatchObject({ before: bases[0], after: "changed" });
  expect(byName.get("empty.txt")?.before).toBe("");
  expect(byName.get("large.txt")?.unavailable).toBe("large");
  expect(byName.get("binary.dat")?.unavailable).toBe("binary");
  expect(byName.get("max.txt")?.before).toBe(max);
  await writeFile(join(workspace, unusual), "updated");
  expect((await load()).overview?.find(f => f.path === unusual)).toMatchObject({
    before: bases[0], after: "updated",
  });
});

it("falls back to checked blobs if the host cannot send batch requests", async () => {
  const original = host.execute;
  const calls = vi.spyOn(host, "execute").mockImplementation((id, input) => {
    if (id === "yomni.process.send-input") throw new Error("Unsupported command");
    return original(id, input);
  });
  try {
    await writeFile(join(workspace, "file.ts"), "new");
    await writeFile(join(workspace, "keep.txt"), "next");
    const commands = new ReviewCommands(new WorkspaceChangeReview(storage));
    const result = await commands.load({}, { context: context(), request: {} } as PluginCommandExecution);
    expect(calls.mock.calls.some(([id]) => id === "yomni.process.send-input")).toBe(true);
    expect(result.overview?.map(({ before, after }) => [before, after])).toEqual([
      ["const value = 1;\n", "new"], ["keep\n", "next"],
    ]);
  } finally {
    calls.mockRestore();
  }
});

it("respects Git line-ending conversion without rewriting the compared text", async () => {
  const changes = new WorkspaceChangeReview(storage);
  const file = join(workspace, "file.ts");
  const lines = Array.from({ length: 1700 }, (_, i) => "line " + i);
  const before = lines.join("\n") + "\n";
  await writeFile(file, before);
  git("commit", "-qam", "LF blob");
  git("config", "core.autocrlf", "true");
  const after = lines.join("\r\n") + "\r\nadded\r\n";
  await writeFile(file, after);
  const result = await changes.current(context(), { kind: "uncommitted" });
  expect(result.files[0]).toMatchObject({ added: 1, removed: 0 });
  const detail = await changes.currentFile(context(), result, "file.ts");
  expect(detail).toMatchObject({ before, after, added: 1, removed: 0 });
  expect(detail?.unavailable).toBeUndefined();
});

it("retains literal line ending changes when Git counts them", async () => {
  const changes = new WorkspaceChangeReview(storage);
  await writeFile(join(workspace, "file.ts"), "const value = 1;\r\n");
  const result = await changes.current(context(), { kind: "uncommitted" });
  expect(await changes.currentFile(context(), result, "file.ts")).toMatchObject({
    before: "const value = 1;\n", after: "const value = 1;\r\n", added: 1, removed: 1,
  });
});

it("ORCA Git change list reads root, commit and branch comparisons from real Git", async () => {
  const review = new WorkspaceChangeReview(storage);
  const oldPath = "Résumé [old] file.txt";
  const renamed = process.platform === "win32" ? "新 [name].txt" : '新\t[name]\n"file".txt';
  await writeFile(join(workspace, oldPath), "distinct rename contents\n");
  await writeFile(join(workspace, "source.txt"), "first line\nsecond line\n");
  await writeFile(join(workspace, "deleted.txt"), "remove this\n");
  await writeFile(join(workspace, "binary.dat"), Buffer.from([0, 1]));
  git("add", ".");
  git("commit", "--amend", "--no-edit");
  const base = git("rev-parse", "HEAD").trim();
  git("branch", "review-base");

  const initial = await review.current(context(), { kind: "commit", ref: base });
  expect(initial.files).toHaveLength(6);
  expect(initial.files.every(({ status }) => status === "added")).toBe(true);
  expect(initial.files).toEqual(expect.arrayContaining([
    expect.objectContaining({ path: "binary.dat", unavailable: "binary" }),
    expect.objectContaining({ path: "source.txt", added: 2, removed: 0 }),
  ]));
  await rename(join(workspace, oldPath), join(workspace, renamed));
  await rm(join(workspace, "deleted.txt"));
  await writeFile(join(workspace, "copy.txt"), "first line\nsecond line\n");
  await writeFile(join(workspace, "source.txt"), "first line\nsecond line\nthird line\n");
  await writeFile(join(workspace, "binary.dat"), Buffer.from([0, 2]));
  await writeFile(join(workspace, "empty.txt"), "");
  git("add", ".");
  git("commit", "-qm", "Review changes");
  const head = git("rev-parse", "HEAD").trim();

  const result = await review.current(context(), { kind: "commit", ref: head });
  expect(result.files).toHaveLength(6);
  expect(result.files).toEqual(expect.arrayContaining([
    { path: "binary.dat", status: "modified", added: 0, removed: 0, unavailable: "binary" },
    { path: "copy.txt", oldPath: "source.txt", pathChange: "copied", status: "modified", added: 0, removed: 0 },
    { path: "deleted.txt", status: "deleted", added: 0, removed: 1 },
    { path: "empty.txt", status: "added", added: 0, removed: 0 },
    { path: renamed, oldPath, pathChange: "renamed", status: "modified", added: 0, removed: 0 },
    { path: "source.txt", status: "modified", added: 1, removed: 0 },
  ]));
  const branch = await review.current(context(), { kind: "branch", ref: "refs/heads/review-base" });
  expect(branch.files).toEqual(result.files);
  expect((await review.current(context(), { kind: "branch", ref: `refs/heads/${git("branch", "--show-current").trim()}` })).files).toEqual([]);
  expect(await review.currentFile(context(), result, renamed)).toMatchObject({
    oldPath, before: "distinct rename contents\n", after: "distinct rename contents\n",
  });
  expect(await review.currentFile(context(), result, "copy.txt")).toMatchObject({
    oldPath: "source.txt", before: "first line\nsecond line\n", after: "first line\nsecond line\n",
  });
  const commands = new ReviewCommands(review);
  const execution = { context: context(), request: {} } as PluginCommandExecution;
  const movedPatch = await commands.patch({ scope: { kind: "commit", ref: head }, path: renamed }, execution);
  const copiedPatch = await commands.patch({ scope: { kind: "commit", ref: head }, path: "copy.txt" }, execution);
  expect(movedPatch.patch).toContain("rename from");
  expect(copiedPatch.patch).toContain("copy from source.txt");
  git("switch", "--detach", base);
  for (const { patch } of [movedPatch, copiedPatch])
    execFileSync("git", ["apply", "--check", "-"], { cwd: workspace, input: patch });
});

it("ORCA Git change list re-reads a same-size rewrite with its mtime preserved", async () => {
  const review = new WorkspaceChangeReview(storage);
  const commands = new ReviewCommands(review);
  const execution = { context: context(), request: {} } as PluginCommandExecution;
  const input = { scope: { kind: "uncommitted" as const }, path: "file.ts" };
  const path = join(workspace, input.path);
  const mtime = new Date("2000-01-01T00:00:00.000Z");

  await writeFile(path, "const value = 2;\n");
  await utimes(path, mtime, mtime);
  const before = await stat(path);
  expect((await commands.load(input, execution)).selected).toMatchObject({
    before: "const value = 1;\n",
    after: "const value = 2;\n",
  });

  await writeFile(path, "const value = 3;\n");
  await utimes(path, mtime, mtime);
  const after = await stat(path);
  expect(after.size).toBe(before.size);
  expect(after.mtimeMs).toBe(before.mtimeMs);
  expect((await commands.load(input, execution)).selected).toMatchObject({
    before: "const value = 1;\n",
    after: "const value = 3;\n",
  });
});

describe("per-turn Git changes", () => {
  it("excludes a fast-forward import and compares a later edit against the imported file", async () => {
    const changes = new WorkspaceChangeReview(storage);
    const branch = git("branch", "--show-current").trim();
    git("switch", "-qc", "upstream");
    await writeFile(join(workspace, "file.ts"), "upstream value\n");
    await writeFile(join(workspace, "upstream.txt"), "only upstream\n");
    git("add", ".");
    git("commit", "-qm", "Upstream changes");
    git("switch", "-q", branch);
    const turn = context();
    const start = await changes.captureWorkspace(turn);
    const capture = changes.beginEvents(turn, undefined, () => {}, start);
    git("pull", "--ff-only", ".", "upstream");
    expect(await capture.finish(turn.signal)).toBeUndefined();

    git("switch", "-qc", "again", "HEAD~1");
    const next = { ...turn, runId: "edit-after-pull" };
    const edit = changes.beginEvents(next, undefined, () => {}, await changes.captureWorkspace(next));
    git("pull", "--ff-only", ".", "upstream");
    await writeFile(join(workspace, "file.ts"), "my change\n");
    git("commit", "-qam", "Local edit after pull");
    await edit.finish(next.signal);
    expect((await changes.load(next, next.runId)).files).toEqual([
      expect.objectContaining({ path: "file.ts", before: "upstream value\n", after: "my change\n" }),
    ]);
  });

  it("retains the conflict resolution from a merge without claiming clean upstream paths", async () => {
    const changes = new WorkspaceChangeReview(storage);
    const branch = git("branch", "--show-current").trim();
    git("switch", "-qc", "upstream");
    await writeFile(join(workspace, "file.ts"), "theirs\n");
    await writeFile(join(workspace, "upstream.txt"), "only upstream\n");
    git("add", ".");
    git("commit", "-qm", "Upstream changes");
    git("switch", "-q", branch);
    await writeFile(join(workspace, "file.ts"), "ours\n");
    git("commit", "-qam", "Local baseline");
    const turn = context();
    const capture = changes.beginEvents(turn, undefined, () => {}, await changes.captureWorkspace(turn));
    expect(() => git("merge", "--no-edit", "upstream")).toThrow();
    await writeFile(join(workspace, "file.ts"), "resolved\n");
    git("add", "file.ts");
    git("commit", "-qm", "Resolve the conflict");
    await capture.finish(turn.signal);
    expect((await changes.load(turn, turn.runId)).files).toEqual([
      expect.objectContaining({ path: "file.ts", before: "ours\n", after: "resolved\n" }),
    ]);
  });

  it.each(["merge", "rebase"])("excludes clean %s and keeps subsequent uncommitted edits", async (operation) => {
    const changes = new WorkspaceChangeReview(storage);
    const branch = git("branch", "--show-current").trim();
    git("switch", "-qc", "upstream");
    await writeFile(join(workspace, "upstream.txt"), "imported\n");
    git("add", ".");
    git("commit", "-qm", "Upstream");
    git("switch", "-q", branch);
    await writeFile(join(workspace, "file.ts"), "earlier work\n");
    git("commit", "-qam", "Previous turn");
    const turn = context();
    const capture = changes.beginEvents(turn, undefined, () => {}, await changes.captureWorkspace(turn));
    if (operation === "merge") git("merge", "--no-edit", "upstream");
    else git("rebase", "upstream");
    await writeFile(join(workspace, "upstream.txt"), "edited after import\n");
    await capture.finish(turn.signal);
    expect((await changes.load(turn, turn.runId)).files).toEqual([
      expect.objectContaining({ path: "upstream.txt", before: "imported\n", after: "edited after import\n" }),
    ]);
  });

  it("captures shell writes from the turn baseline and merges explicit file events", async () => {
    const changes = new WorkspaceChangeReview(storage);
    const turn = context();
    expect(await changes.history(turn)).toEqual([]);
    await writeFile(join(workspace, "file.ts"), "before turn\n");
    await writeFile(join(workspace, "pre-existing.txt"), "leave this alone\n");
    const snapshot = await changes.captureWorkspace(turn);
    expect(snapshot).toBeDefined();

    let sendBarrier!: (input: object) => void;
    const barrier = new Promise<object>((resolve) => { sendBarrier = resolve; });
    const stream = (async function* () {
      yield { type: "change", runId: turn.runId, path: "new.txt", before: null, after: "first write\n" };
      yield { type: "barrier", ...await barrier };
    })();
    const closed = Promise.withResolvers<never>();
    void closed.promise.catch(() => {});
    const subscription = {
      [Symbol.asyncIterator]() { return this; },
      async next() {
        const event = await stream.next();
        return event.done ? closed.promise : event;
      },
      async return() {
        closed.reject(new Error("Service channel closed"));
        return { done: true, value: undefined };
      },
    };
    const service = {
      subscribe: () => subscription,
      call: async (_method: string, input: object) => sendBarrier(input),
    } as unknown as ServiceHandle;
    const capture = changes.beginEvents(turn, service, () => {}, snapshot);
    await writeFile(join(workspace, "new.txt"), "first write\nshell appended\n");
    await writeFile(join(workspace, "file.ts"), "after turn\n");
    await writeFile(join(workspace, "shell only.txt"), "untracked\n");
    await writeFile(join(workspace, "todo.html"), "<h1>Todo</h1>\n");
    git("add", "file.ts");
    git("commit", "-qm", "Commit during the turn");
    const summary = await capture.finish(turn.signal);
    expect(summary?.incomplete).toBeUndefined();
    expect(summary?.files.map(({ path }) => path).sort()).toEqual([
      "file.ts", "new.txt", "shell only.txt", "todo.html",
    ]);
    const saved = await changes.load(turn, turn.runId);
    expect(saved.files).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "file.ts", before: "before turn\n", after: "after turn\n" }),
      expect.objectContaining({ path: "new.txt", status: "added", added: 2 }),
      expect.objectContaining({ path: "shell only.txt", status: "added", added: 1 }),
    ]));
    expect(await changes.history(turn)).toMatchObject([
      { runId: turn.runId, recordedAt: expect.any(Number), files: 4 },
    ]);
    expect(await changes.history({ ...turn, projectId: "other" })).toEqual([]);
    expect(
      await new ReviewCommands(changes).card({ runId: turn.runId }, {
        context: turn,
      } as PluginCommandExecution),
    ).toMatchObject({ artifact: "todo.html" });
  });
  it("tracks all project files regardless of visualization-like names", async () => {
    const changes = new WorkspaceChangeReview(storage);
    await mkdir(join(workspace, ".yomni/visualizations"), { recursive: true });
    await mkdir(join(workspace, "src/.yomni/visualizations"), {
      recursive: true,
    });
    await writeFile(
      join(workspace, ".yomni/visualizations/scene.html"),
      "<svg>Scratch</svg>\n",
    );
    await writeFile(
      join(workspace, "four-seasons-simulator.html"),
      "<html>User project</html>\n",
    );
    await writeFile(
      join(workspace, "src/.yomni/visualizations/page.html"),
      "<html>Nested project</html>\n",
    );
    await writeFile(join(workspace, ".yomni/settings.json"), "{}\n");
    const untracked = await changes.current(context(), { kind: "uncommitted" });
    expect(untracked.files.map((file) => file.path).sort()).toEqual([
      ".yomni/settings.json",
      ".yomni/visualizations/scene.html",
      "four-seasons-simulator.html",
      "src/.yomni/visualizations/page.html",
    ]);
    // Deliberate Git ownership wins for explicit reviews, including immutable
    // comparisons. This is not a filename-wide HTML exclusion or ignore rule.
    git("add", ".yomni/visualizations/scene.html");
    const staged = await changes.current(context(), { kind: "staged" });
    expect(staged.files.map((file) => file.path)).toContain(
      ".yomni/visualizations/scene.html",
    );
    git("commit", "-qm", "Track selected visualization explicitly");
    await writeFile(
      join(workspace, ".yomni/visualizations/scene.html"),
      "<svg>Deliberate edit</svg>\n",
    );
    const tracked = await changes.current(context(), { kind: "unstaged" });
    expect(tracked.files.map((file) => file.path)).toContain(
      ".yomni/visualizations/scene.html",
    );
    const committed = await changes.current(context(), {
      kind: "commit",
      ref: git("rev-parse", "HEAD").trim(),
    });
    expect(committed.files.map((file) => file.path)).toEqual([
      ".yomni/visualizations/scene.html",
    ]);
  });
  it("compares staged, unstaged, immutable commits and branches independently", async () => {
    const changes = new WorkspaceChangeReview(storage);
    const initial = git("rev-parse", "HEAD").trim();
    git("branch", "baseline");
    await writeFile(join(workspace, "file.ts"), "const value = 2;\n");
    git("add", "file.ts");
    await writeFile(join(workspace, "file.ts"), "const value = 3;\n");
    const staged = await changes.current(context(), { kind: "staged" });
    expect(
      (await changes.currentFile(context(), staged, "file.ts"))?.after,
    ).toBe("const value = 2;\n");
    const unstaged = await changes.current(context(), { kind: "unstaged" });
    expect(
      (await changes.currentFile(context(), unstaged, "file.ts"))?.before,
    ).toBe("const value = 2;\n");
    git("commit", "-qm", "second");
    const committed = await changes.current(context(), {
      kind: "commit",
      ref: git("rev-parse", "HEAD").trim(),
    });
    expect(
      (await changes.currentFile(context(), committed, "file.ts"))?.after,
    ).toBe("const value = 2;\n");
    const branch = await changes.current(context(), {
      kind: "branch",
      ref: "refs/heads/baseline",
    });
    expect(branch.files.map((file) => file.path)).toEqual(["file.ts"]);
    const first = await changes.current(context(), {
      kind: "commit",
      ref: initial,
    });
    expect(first.files.length).toBe(2);
    await expect(
      changes.current(context(), { kind: "commit", ref: "--output=evil" }),
    ).rejects.toThrow();
  });
});

it("enters branch selection without comparing an empty ref and honors remote HEAD", async () => {
  const commands = new ReviewCommands(new WorkspaceChangeReview(storage));
  const execution = {
    context: context(),
    request: {},
    command: {},
  } as PluginCommandExecution;
  const pending = await commands.load({ scope: { kind: "branch" } }, execution);
  expect(pending.scope).toEqual({ kind: "branch" });
  expect(pending.files).toEqual([]);
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  const result = await commands.load({ scope: { kind: "branch" } }, execution);
  expect(result.scope).toEqual({
    kind: "branch",
    ref: "refs/remotes/origin/main",
  });
  expect(
    result.git?.branches.some((branch) => branch.ref.endsWith("/HEAD")),
  ).toBe(false);
  await expect(
    commands.load({ scope: { kind: "branch", ref: "missing" } }, execution),
  ).rejects.toThrow("Selected revision is unavailable");
});

it("materializes selected and overview files once per load", async () => {
  await writeFile(join(workspace, "file.ts"), "const value = 3;\n");
  await writeFile(join(workspace, "keep.txt"), "changed\n");
  const changes = new WorkspaceChangeReview(storage);
  const reads = vi.spyOn(changes, "currentFile");
  const result = await new ReviewCommands(changes).load(
    { scope: { kind: "uncommitted" }, path: "file.ts" },
    { context: context(), request: {}, command: {} } as PluginCommandExecution,
  );
  expect(result.selected?.after).toBe("const value = 3;\n");
  expect(reads.mock.calls.map((call) => call[2]).sort()).toEqual([
    "file.ts",
    "keep.txt",
  ]);
  expect(result.overview).toHaveLength(2);
});

it("keeps full review data and patches for hidden test files in worktree and turn scopes", async () => {
  const changes = new WorkspaceChangeReview(storage);
  const commands = new ReviewCommands(changes);
  const turn = context();
  const execution = {
    context: turn,
    request: {},
    command: {},
  } as PluginCommandExecution;
  const snapshot = await changes.captureWorkspace(turn);
  const capture = changes.beginEvents(turn, undefined, () => {}, snapshot);
  const path = "file.test.ts";
  await writeFile(join(workspace, path), "const expected = 2;\n");
  await writeFile(join(workspace, "file.ts"), "const value = 2;\n");
  await capture.finish(turn.signal);

  for (const input of [
    { scope: { kind: "uncommitted" as const } },
    { scope: { kind: "turn" as const }, runId: turn.runId },
  ]) {
    const review = await commands.load(input, execution);
    expect(review.files.map((file) => file.path).sort()).toEqual([
      path,
      "file.ts",
    ]);
    expect(review.added).toBe(2);
    expect(
      filterReviewFiles(review.files, true).visibleFiles.map((file) => file.path),
    ).toEqual(["file.ts"]);
    const linked = await commands.load(input, {
      ...execution,
      request: {
        ...execution.request,
        resource: JSON.stringify({ runId: input.runId, path }),
      },
    });
    expect(linked).toMatchObject({ navigation: { path }, selected: { path } });
    expect(
      filterReviewFiles(linked.files, true, linked.navigation?.path).visibleFiles,
    ).toHaveLength(2);
    const { patch } = await commands.patch({ ...input, path }, execution);
    expect(patch).toContain(`+++ b/${path}`);
    expect(patch).toContain("+const expected = 2;");
  }
});

it("keeps the branch name on a normal checkout and handles detached HEAD in review options", async () => {
  const commands = new ReviewCommands(new WorkspaceChangeReview(storage));
  const execution = { context: context(), request: {}, command: {} } as PluginCommandExecution;
  const branch = git("symbolic-ref", "--short", "HEAD").trim();
  expect((await commands.load({}, execution)).git?.currentBranch).toBe(branch);
  git("checkout", "--detach", "-q");
  expect((await commands.load({}, execution)).git?.currentBranch).toBe("HEAD");
});
