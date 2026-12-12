import { afterEach, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginCommandExecution, ServiceHandle } from "@yomni/plugin-sdk";
import { ProjectRepositories } from "../src/project-repositories";
import { WorkspaceChangeReview } from "../src/run-changes";
import { ReviewCommands } from "../src/commands/review";
vi.mock("../src/adapters/host", async () => ({
  ...(await import("./workspace-fixture")).workspaceFixture,
  withCommands: (_c: unknown, work: () => unknown) => work(),
}));
const temp: string[] = [];
afterEach(async () => {
  for (const path of temp.splice(0))
    await rm(path, { recursive: true, force: true, maxRetries: 3 });
});
it("attributes same-name files and exact turn deltas across discovered and attached repositories", async () => {
  const base = await realpath(
    await mkdtemp(join(tmpdir(), "yomni-multirepo-")),
  );
  temp.push(base);
  const parent = join(base, "project"),
    child = join(parent, "libs", "first"),
    external = join(base, "second"),
    ordinary = join(base, "notes"),
    fake = join(parent, "broken", ".git");
  for (const path of [child, external, ordinary, fake])
    await mkdir(path, { recursive: true });
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
  for (const path of [child, external]) {
    git(path, "init", "-q", "-b", "main");
    await writeFile(join(path, "same.txt"), "original\n");
    git(path, "add", ".");
    git(
      path,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "-qm",
      "initial",
    );
  }
  let linked = true;
  const handle = {
    call: async (_op: string, _in: unknown, scope: { sessionId: string }) =>
      scope.sessionId === "session" && linked
        ? [
            { resourceId: "second", name: "second", path: external },
            { resourceId: "notes", name: "notes", path: ordinary },
          ]
        : [],
  } as unknown as ServiceHandle;
  const repositories = new ProjectRepositories({
    services: { conversationFolders: handle },
  });
  const context = {
    sessionId: "session",
    projectId: "project",
    runId: "run",
    workspacePath: parent,
    signal: new AbortController().signal,
  };
  const items = await repositories.list(context);
  expect(items.map((i) => [i.id, i.kind])).toEqual([
    ["dir:libs/first", "git"],
    ["folder:second", "git"],
    ["folder:notes", "plain"],
  ]);
  const changes = new WorkspaceChangeReview(join(base, "history"));
  const snapshots = await Promise.all(
    items
      .filter((i) => i.kind === "git")
      .map((i) =>
        changes.captureWorkspace(context, { id: i.id, path: i.path! }),
      ),
  );
  const capture = changes.beginEvents(
    context,
    undefined,
    () => {},
    snapshots.filter((i) => !!i),
  );
  await writeFile(join(child, "same.txt"), "child changed\n");
  await writeFile(join(external, "same.txt"), "external changed\n");
  const result = await capture.finish(context.signal);
  expect(result?.files.length).toBe(2);
  const commands = new ReviewCommands(changes, repositories);
  const run = async (id: string, kind: "turn" | "uncommitted") =>
    commands.load(
      { scope: { kind }, ...(kind === "turn" ? { runId: "run" } : {}) },
      {
        context,
        request: { resource: JSON.stringify({ repositoryId: id }) },
      } as PluginCommandExecution,
    );
  for (const kind of ["turn", "uncommitted"] as const) {
    expect((await run("dir:libs/first", kind)).selected).toMatchObject({
      path: "same.txt",
      after: "child changed\n",
    });
    expect((await run("folder:second", kind)).selected).toMatchObject({
      path: "same.txt",
      after: "external changed\n",
    });
  }
  const next = { ...context, runId: "second-turn" };
  const firstRepo = items[0]!;
  const nextSnapshot = await changes.captureWorkspace(next, {id:firstRepo.id,path:firstRepo.path!});
  const secondTurn = changes.beginEvents(next, undefined, () => {}, nextSnapshot);
  await writeFile(join(child, "same.txt"), "next child change\n");
  await secondTurn.finish(next.signal);
  expect((await changes.latest(context, firstRepo.id))?.runId).toBe("second-turn");
  expect((await changes.latest(context, "folder:second"))?.runId).toBe("run");
  await expect(
    repositories.resolve("dir:../second", context),
  ).rejects.toThrow();
  await expect(
    repositories.resolve("folder:second", { ...context, sessionId: "other" }),
  ).rejects.toThrow();
  linked = false;
  await expect(run("folder:second", "uncommitted")).rejects.toThrow();
});
