import { vi } from "vitest";
vi.mock("../src/adapters/host", async () => ({
  ...(await import("./workspace-fixture")).workspaceFixture,
  withCommands: (_commands: unknown, operation: () => Promise<unknown>) =>
    operation(),
}));
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ReviewCommands } from "../src/commands/review";
import type { PluginCommandExecution } from "@pal/plugin-sdk";
import { WorkspaceChangeReview } from "../src/run-changes";
import * as hostCommands from "../src/adapters/host";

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
  root = await mkdtemp(join(tmpdir(), "modera-turn-changes-"));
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
describe("per-turn Git changes", () => {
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
  it("excludes pre-existing edits and coalesces repeated edits from the actual baseline", async () => {
    await writeFile(join(workspace, "file.ts"), "const value = 7;\n");
    await writeFile(join(workspace, "existing.txt"), "user draft\n");
    const changes = new WorkspaceChangeReview(storage),
      capture = (await changes.begin(context()))!;
    await writeFile(join(workspace, "file.ts"), "const value = 8;\n");
    await writeFile(join(workspace, "file.ts"), "const value = 9;\n");
    const summary = (await capture.finish(signal()))!;
    expect(summary.files.map((file) => file.path)).toEqual(["file.ts"]);
    expect(summary.added).toBe(1);
    expect(summary.removed).toBe(1);
    const review = await new WorkspaceChangeReview(storage).load(
      context(),
      "run",
    );
    expect(review.files[0]?.before).toBe("const value = 7;\n");
    expect(review.files[0]?.after).toBe("const value = 9;\n");
  });
  it("retains historical diff after committing and after later edits", async () => {
    const changes = new WorkspaceChangeReview(storage),
      capture = (await changes.begin(context()))!;
    await writeFile(join(workspace, "file.ts"), "const value = 2;\n");
    git("add", ".");
    git("commit", "-qm", "agent change");
    const summary = (await capture.finish(signal()))!;
    expect(git("status", "--porcelain").trim()).toBe("");
    expect(summary.files).toHaveLength(1);
    await writeFile(join(workspace, "file.ts"), "const value = 3;\n");
    const review = await new WorkspaceChangeReview(storage).load(
      context(),
      "run",
    );
    expect(review.files[0]?.after).toBe("const value = 2;\n");
    await expect(
      changes.load({ ...context(), projectId: "other" }, "run"),
    ).rejects.toThrow("scope mismatch");
  });
  it("records new untracked and deleted files without touching the Git index", async () => {
    const changes = new WorkspaceChangeReview(storage),
      capture = (await changes.begin(context()))!;
    const index = await readFile(join(workspace, ".git", "index"));
    await writeFile(join(workspace, "new.txt"), "new\n");
    await rm(join(workspace, "file.ts"));
    const summary = (await capture.finish(signal()))!;
    expect(summary.files.map((file) => [file.path, file.status])).toEqual([
      ["file.ts", "deleted"],
      ["new.txt", "added"],
    ]);
    expect(await readFile(join(workspace, ".git", "index"))).toEqual(index);
  });
  it("omits unchanged turns and safely describes binary changes", async () => {
    const changes = new WorkspaceChangeReview(storage);
    expect(
      await (await changes.begin(context()))!.finish(signal()),
    ).toBeUndefined();
    const capture = (await changes.begin(context()))!;
    await writeFile(join(workspace, "image.bin"), Buffer.from([0, 1, 2]));
    const summary = (await capture.finish(signal()))!;
    expect(summary.files[0]).toMatchObject({
      path: "image.bin",
      status: "added",
      unavailable: "binary",
    });
    expect(
      (await changes.load(context(), "run")).files[0]?.after,
    ).toBeUndefined();
  });
  it("supports an unborn repository and an ordinary empty folder", async () => {
    const empty = join(root, "empty");
    await mkdir(empty);
    const ordinary = await new WorkspaceChangeReview(storage).begin({
      ...context(),
      workspacePath: empty,
    });
    expect(ordinary).toBeDefined();
    expect(await ordinary!.finish(signal())).toBeUndefined();
    git("checkout", "--orphan", "fresh");
    git("rm", "-rf", ".");
    const changes = new WorkspaceChangeReview(storage),
      capture = (await changes.begin(context()))!;
    await writeFile(join(workspace, "first.txt"), "first\n");
    expect((await capture.finish(signal()))?.files[0]?.status).toBe("added");
  });
});

describe("ordinary workspace review", () => {
  beforeEach(async () => {
    workspace = join(root, "ordinary");
    await mkdir(workspace);
  });
  it("captures direct filesystem changes, creation and deletion without creating a repository", async () => {
    await writeFile(join(workspace, "edit.txt"), "before\n");
    await writeFile(join(workspace, "delete.txt"), "old\n");
    await writeFile(
      join(workspace, "untouched.txt"),
      "user existing content\n",
    );
    const changes = new WorkspaceChangeReview(storage),
      capture = (await changes.begin(context()))!;
    await writeFile(join(workspace, "edit.txt"), "middle\n");
    await writeFile(join(workspace, "edit.txt"), "after\n");
    await writeFile(join(workspace, "new.txt"), "new\n");
    await rm(join(workspace, "delete.txt"));
    const result = (await capture.finish(signal()))!;
    expect(result.files.map((file) => [file.path, file.status])).toEqual([
      ["delete.txt", "deleted"],
      ["edit.txt", "modified"],
      ["new.txt", "added"],
    ]);
    await expect(readFile(join(workspace, ".git", "HEAD"))).rejects.toThrow();
    await writeFile(join(workspace, "edit.txt"), "later\n");
    const saved = await new WorkspaceChangeReview(storage).current(context());
    expect(saved.files.find((file) => file.path === "edit.txt")).toMatchObject({
      before: "before\n",
      after: "after\n",
    });
    expect(
      await changes.currentFile(context(), saved, "edit.txt"),
    ).toMatchObject({ after: "after\n" });
  });
  it("excludes dependency folders and honors workspace ignore rules", async () => {
    await mkdir(join(workspace, "node_modules"));
    await mkdir(join(workspace, "generated"));
    await writeFile(join(workspace, ".gitignore"), "generated/\n*.log\n");
    const changes = new WorkspaceChangeReview(storage),
      capture = (await changes.begin(context()))!;
    await writeFile(
      join(workspace, "node_modules", "package.js"),
      "dependency\n",
    );
    await writeFile(join(workspace, "generated", "out.txt"), "generated\n");
    await writeFile(join(workspace, "debug.log"), "ignored\n");
    await writeFile(join(workspace, "file.txt"), "included\n");
    expect(
      (await capture.finish(signal()))!.files.map((file) => file.path),
    ).toEqual(["file.txt"]);
  });
  it("coalesces reverted edits into no change", async () => {
    await writeFile(join(workspace, "file.txt"), "original\n");
    const capture = (await new WorkspaceChangeReview(storage).begin(
      context(),
    ))!;
    await writeFile(join(workspace, "file.txt"), "temporary\n");
    await writeFile(join(workspace, "file.txt"), "original\n");
    expect(await capture.finish(signal())).toBeUndefined();
  });
});

it("keeps exact before/after image bytes through Git and historical turn reviews", async () => {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMZkAAAAASUVORK5CYII=",
    "base64",
  );
  const next = Buffer.concat([png, Buffer.from("changed")]);
  await writeFile(join(workspace, "picture.png"), png);
  git("add", "picture.png");
  git("commit", "-qm", "image baseline");
  const changes = new WorkspaceChangeReview(storage);
  const capture = (await changes.begin(context()))!;
  await writeFile(join(workspace, "picture.png"), next);
  const summary = (await capture.finish(signal()))!;
  const review = await changes.load(context(), "run");
  expect(review.files[0]?.beforeImage).toBe(
    `data:image/png;base64,${png.toString("base64")}`,
  );
  expect(review.files[0]?.afterImage).toBe(
    `data:image/png;base64,${next.toString("base64")}`,
  );
  expect(summary.files[0]).not.toHaveProperty("beforeImage");
  const current = await changes.current(context());
  const selected = await changes.currentFile(context(), current, "picture.png");
  expect(selected?.beforeImage).toBe(review.files[0]?.beforeImage);
  expect(selected?.afterImage).toBe(review.files[0]?.afterImage);
  await writeFile(join(workspace, "picture.png"), "later unrelated bytes");
  expect((await changes.load(context(), "run")).files[0]?.afterImage).toBe(
    review.files[0]?.afterImage,
  );
});

it("review command returns complete historical before/after for added, edited and deleted files", async () => {
  const changes = new WorkspaceChangeReview(storage);
  const capture = (await changes.begin(context()))!;
  await writeFile(join(workspace, "file.ts"), "const value = 2;\n");
  await writeFile(join(workspace, "new.js"), "const added = true;\n");
  await rm(join(workspace, "keep.txt"));
  await capture.finish(signal());
  await writeFile(join(workspace, "file.ts"), "later edit\n");
  const execution = {
    context: context(),
    request: {},
    commands: {},
  } as PluginCommandExecution;
  const result = await new ReviewCommands(changes).load(
    { runId: "run", path: "file.ts" },
    execution,
  );
  const expected = [
    {
      path: "file.ts",
      before: "const value = 1;\n",
      after: "const value = 2;\n",
    },
    { path: "keep.txt", before: "keep\n", after: "" },
    { path: "new.js", before: "", after: "const added = true;\n" },
  ];
  expect(result.overview).toHaveLength(3);
  for (const file of expected)
    expect(
      result.overview?.find((item) => item.path === file.path),
    ).toMatchObject(file);
  expect(result.selected).toMatchObject(expected[0]!);
  const preview = await new ReviewCommands(changes).preview(
    { runId: "run", path: "file.ts" },
    execution,
  );
  expect(preview.preview).toBe(true);
  expect(preview.selected).toMatchObject(expected[0]!);
  expect(preview).not.toHaveProperty("overview");
  const card = await new ReviewCommands(changes).card(
    { runId: "run" },
    execution,
  );
  expect(card.files.map((file) => file.path)).toEqual(
    result.files.map((file) => file.path),
  );
  expect(
    card.files.every((file) => !("before" in file) && !("after" in file)),
  ).toBe(true);
  expect(
    result.files.every((file) => !("before" in file) && !("after" in file)),
  ).toBe(true);
});

it("keeps user images but excludes reserved generated artifacts from the message card", async () => {
  const changes = new WorkspaceChangeReview(storage);
  const capture = (await changes.begin(context()))!;
  const folder = "generated-images/12345678-1234-1234-1234-123456789abc";
  await mkdir(join(workspace, folder), { recursive: true });
  await writeFile(join(workspace, folder, "metadata.json"), "{}\n");
  await writeFile(join(workspace, "cover.png"), "user image");
  await capture.finish(signal());
  const card = await new ReviewCommands(changes).card({ runId: "run" }, {
    context: context(),
    request: {},
    commands: {},
  } as PluginCommandExecution);
  expect(card.files.map((file) => file.path)).toEqual(["cover.png"]);
  expect(card.added).toBe(card.files[0]!.added);
  expect(card.removed).toBe(card.files[0]!.removed);
});

it("reports Git discovery failures without discarding a captured turn", async () => {
  const changes = new WorkspaceChangeReview(storage);
  const capture = (await changes.begin(context()))!;
  await writeFile(join(workspace, "file.ts"), "const value = 3;\n");
  await capture.finish(signal());
  const original = hostCommands.execute;
  const command = vi
    .spyOn(hostCommands, "execute")
    .mockImplementation((id, input) =>
      id === "pal.process.start"
        ? Promise.reject(new Error("Git command unavailable"))
        : original(id, input),
    );
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const result = await new ReviewCommands(changes).load({ runId: "run" }, {
      context: context(),
      request: {},
      commands: {},
    } as PluginCommandExecution);
    expect(result.gitError).toBe(true);
    expect(result.git).toBeUndefined();
    expect(result.selected?.after).toBe("const value = 3;\n");
    expect(warn).toHaveBeenCalledOnce();
  } finally {
    command.mockRestore();
    warn.mockRestore();
  }
});

it("enters branch selection without comparing an empty ref and honors remote HEAD", async () => {
  const commands = new ReviewCommands(new WorkspaceChangeReview(storage));
  const execution = {
    context: context(),
    request: {},
    commands: {},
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
    { context: context(), request: {}, commands: {} } as PluginCommandExecution,
  );
  expect(result.selected?.after).toBe("const value = 3;\n");
  expect(reads.mock.calls.map((call) => call[2]).sort()).toEqual([
    "file.ts",
    "keep.txt",
  ]);
  expect(result.overview).toHaveLength(2);
});
