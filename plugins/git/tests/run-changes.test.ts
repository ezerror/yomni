import { vi } from "vitest";
vi.mock("../src/adapters/host", async () => ({
  ...(await import("./workspace-fixture")).workspaceFixture,
  withCommands: (_commands: unknown, operation: () => Promise<unknown>) =>
    operation(),
}));
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ReviewCommands } from "../src/commands/review";
import type { PluginCommandExecution } from "@yomni/plugin-sdk";
import { WorkspaceChangeReview } from "../src/run-changes";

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
describe("per-turn Git changes", () => {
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
