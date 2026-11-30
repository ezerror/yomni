import { randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import type {
  ServiceCallContext,
  ServiceHandle,
} from "@yomni/contracts/plugin";
import { ProjectWorktreeRoots } from "../src/project-worktree-root";
import { WorktreeManager } from "../src/worktrees";
import { WorktreesOwner } from "../src/owner";
import { WorktreeStore } from "../src/store";

const fixtures: string[] = [];
afterEach(async () => {
  for (const root of fixtures.splice(0)) {
    const child = relative(tmpdir(), root);
    if (!child.startsWith("yomni-project-worktree-") || isAbsolute(child))
      throw new Error("Unexpected worktree fixture");
    await rm(root, { recursive: true, force: true });
  }
});
const input = { name: "Interactive", ref: "HEAD", mode: "deferred" };
const repositoryResource = randomUUID();
const context: ServiceCallContext = {
  caller: "test.consumer",
  projectId: "project",
  depth: 0,
  signal: new AbortController().signal,
};
const service = (call: ServiceHandle["call"]): ServiceHandle => ({
  call,
  async *subscribe() {},
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "yomni-project-worktree-"));
  fixtures.push(root);
  const repo = join(root, "repo"),
    selected = join(root, "custom root"),
    alternate = join(root, "second root"),
    storage = join(root, "state"),
    interactive = join(storage, "interactive-worktrees"),
    managed = join(storage, "worktrees"),
    manager = new WorktreeManager(storage, interactive);
  for (const directory of [repo, selected, alternate]) await mkdir(directory);
  await manager.git(repo, ["init", "-b", "main"]);
  await writeFile(join(repo, "base.txt"), "base\n");
  await manager.git(repo, ["add", "base.txt"]);
  await manager.git(repo, [
    "-c",
    "user.name=Worktree Test",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-m",
    "base",
  ]);
  const projects = service(async (_, raw) => {
    const { id } = raw as { id: string };
    return { id, path: repo, source: id === "remote" ? "ssh" : "local" };
  });
  const settings = () =>
    new ProjectWorktreeRoots(
      storage,
      () => projects,
      manager.repositoryIdentity.bind(manager),
    );
  let registerFailure = false;
  const resources = service(async (method, raw) => {
    if (method === "resolve") return { id: repositoryResource, path: repo };
    if (method === "register") {
      if (registerFailure) {
        registerFailure = false;
        throw new Error("lost workspace registration");
      }
      return { id: randomUUID(), path: (raw as { path: string }).path };
    }
    throw new Error("Unexpected resource operation");
  });
  const leases = service(async () => ({
    signal: context.signal,
    assertActive() {},
    release() {},
  }));
  const open = async () => {
    const store = new WorktreeStore(join(storage, "task-records.json"));
    const roots = settings();
    const owner = new WorktreesOwner(
      store,
      managed,
      { resources, leases, removals: service(async () => undefined) },
      roots.forWorkspace.bind(roots),
    );
    await owner.initialize();
    return { roots, owner, store };
  };
  const createInteractive = (roots: ProjectWorktreeRoots) =>
    manager.create(repo, input, context.signal, undefined, () =>
      roots.forWorkspace("project", repo, context.signal),
    );
  return {
    root,
    repo,
    selected,
    alternate,
    managed,
    interactive,
    manager,
    open,
    createInteractive,
    failOnce: () => {
      registerFailure = true;
    },
  };
}
const task = (key: string) => ({
  repositoryResource,
  key,
  checkout: "detached" as const,
});

it("shares the project directory while retaining original interactive and historical task records", async () => {
  const {
    repo,
    interactive,
    managed,
    selected,
    alternate,
    manager,
    open,
    createInteractive,
  } = await fixture();
  const original = await open();
  const oldInteractive = await createInteractive(original.roots);
  const oldTask = await original.owner.allocate(task("old"), context);
  expect(dirname(dirname(oldInteractive.path))).toBe(interactive);
  expect(dirname(oldTask.path)).toBe(managed);
  await original.roots.update("project", selected, context.signal);
  const newInteractive = await createInteractive(original.roots);
  const newTask = await original.owner.allocate(task("configured"), context);
  expect(dirname(dirname(newInteractive.path))).toBe(selected);
  expect(dirname(newTask.path)).toBe(selected);
  await writeFile(join(newTask.path, "keep.txt"), "local edits");
  await original.roots.update("project", alternate, context.signal);
  await original.owner.close();

  const reopened = await open();
  const nextTask = await reopened.owner.allocate(task("new"), context);
  expect(dirname(nextTask.path)).toBe(alternate);
  expect((await reopened.owner.allocate(task("old"), context)).path).toBe(
    oldTask.path,
  );
  expect(
    (await reopened.owner.allocate(task("configured"), context)).path,
  ).toBe(newTask.path);
  expect((await reopened.owner.inspect(newTask.id, context)).dirty).toBe(true);
  expect(await readFile(join(newTask.path, "keep.txt"), "utf8")).toBe(
    "local edits",
  );
  expect(
    resolve(
      (await manager.list(repo)).entries.find(
        ({ id }) => id === oldInteractive.id,
      )!.path,
    ),
  ).toBe(oldInteractive.path);
  await reopened.roots.update("project", null, context.signal);
  expect(
    dirname((await reopened.owner.allocate(task("reset"), context)).path),
  ).toBe(managed);
  await reopened.owner.close();
});

it("recovers an interrupted allocation in its recorded directory after switching roots", async () => {
  const { selected, alternate, open, failOnce } = await fixture();
  const first = await open();
  await first.roots.update("project", selected, context.signal);
  failOnce();
  await expect(
    first.owner.allocate(task("interrupted"), context),
  ).rejects.toThrow("lost workspace registration");
  const receipt = first.store.records()[0]!;
  expect(receipt.state).toBe("allocating");
  expect(receipt.root).toBe(selected);
  await first.roots.update("project", alternate, context.signal);
  await first.owner.close();
  const next = await open();
  expect((await next.owner.allocate(task("interrupted"), context)).path).toBe(
    receipt.workspace.path,
  );
  expect(
    dirname((await next.owner.allocate(task("fresh"), context)).path),
  ).toBe(alternate);
  await next.owner.close();
});

it("rejects unavailable locations, preserves data and keeps projectless work on defaults", async () => {
  const { root, selected, managed, open, createInteractive } = await fixture();
  const { roots, owner, store } = await open();
  const keep = join(selected, "user.txt");
  await writeFile(keep, "keep");
  await roots.update("project", selected, context.signal);
  await expect(roots.update("project", keep, context.signal)).rejects.toThrow(
    "writable",
  );
  await expect(
    roots.update("project", join(root, "unavailable"), context.signal),
  ).rejects.toThrow("writable");
  await expect(
    roots.update("remote", selected, context.signal),
  ).rejects.toThrow();
  expect(await roots.setting("project", context.signal)).toBe(selected);
  expect(await readFile(keep, "utf8")).toBe("keep");
  const offline = join(root, "offline");
  await rename(selected, offline);
  await expect(createInteractive(roots)).rejects.toThrow("writable");
  await expect(owner.allocate(task("new"), context)).rejects.toThrow(
    "writable",
  );
  expect(store.records()).toEqual([]);
  expect(await readFile(join(offline, "user.txt"), "utf8")).toBe("keep");
  const { projectId: _project, ...unscoped } = context;
  expect(dirname((await owner.allocate(task("unscoped"), unscoped)).path)).toBe(
    managed,
  );
  await owner.close();
});

it("copies local edits when the selected root is inside the repository", async () => {
  const { repo, manager, open } = await fixture();
  const { roots, owner } = await open();
  const nested = join(repo, "new-worktrees");
  await mkdir(nested);
  await roots.update("project", nested, context.signal);
  await writeFile(join(repo, "base.txt"), "edited\n");
  await writeFile(join(repo, "untracked.txt"), "untracked\n");
  const allocated = await owner.allocate(
    {
      ...task("nested"),
      includeLocalChanges: true,
      baseBranch: "main",
    },
    context,
  );
  expect(dirname(allocated.path)).toBe(nested);
  expect(await readFile(join(allocated.path, "base.txt"), "utf8")).toBe(
    "edited\n",
  );
  expect(await readFile(join(allocated.path, "untracked.txt"), "utf8")).toBe(
    "untracked\n",
  );
  expect((await manager.list(repo)).entries).toHaveLength(2);
  await owner.close();
});
