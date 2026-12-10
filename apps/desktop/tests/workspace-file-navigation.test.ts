import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import type { Project, SessionId, ToolContext } from "@yomni/contracts";
import type { WorkspaceResource } from "@yomni/contracts/workspace-resources";
import { installRemoteWorkspaceTransport } from "@yomni/plugin-sdk/workspace-transport";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createWorkspaceFileNavigation } from "../src/main/plugins/navigation/workspace-file-navigation";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, realpath: vi.fn(actual.realpath) };
});

let directory: string;
let stopRemote: () => void;
const remoteRealpath = vi.fn<(path: string) => Promise<string>>();
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "yomni-worktree-navigation-"));
  remoteRealpath.mockReset().mockImplementation(async (path) => path);
  stopRemote = installRemoteWorkspaceTransport({
    async file(operation, args) {
      if (operation !== "realpath" || typeof args[0] !== "string")
        throw new Error("Unexpected remote file operation");
      return remoteRealpath(args[0]);
    },
    spawn() {
      throw new Error("Unexpected remote process");
    },
    async pty() {
      throw new Error("Unexpected remote terminal");
    },
  });
});
afterEach(async () => {
  stopRemote();
  await rm(directory, { recursive: true, force: true });
});

const resource = (id: string, path: string): WorkspaceResource => ({
  id,
  path,
  managed: false,
  createdAt: "",
});
const project = (
  id: string,
  item: WorkspaceResource,
  source: Project["source"] = "local",
): Project => ({
  id,
  resourceId: item.id,
  name: id,
  path: item.path,
  source,
});
const conversation = (
  id: string,
  projectId: string,
  item: WorkspaceResource,
) => ({
  id: id as SessionId,
  projectId,
  title: id,
  updatedAt: id,
  workspaceBinding: { resourceId: item.id, path: item.path },
});
const context = (projectId: string, workspacePath: string): ToolContext => ({
  projectId,
  workspacePath,
  sessionId: "source-session",
  runId: "ui",
  signal: new AbortController().signal,
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((ready) => {
    resolve = ready;
  });
  return { promise, resolve };
}

function fixture(
  projects: Project[],
  resources: WorkspaceResource[],
  sessions: ReturnType<typeof conversation>[],
) {
  const catalog: Parameters<typeof createWorkspaceFileNavigation>[0] = {
    projects: async () => projects,
    resources: async () => resources,
    worktrees: async () => ({ bindings: [] }),
    conversations: {
      catalog: async () => sessions,
      getSummary: async (id) => sessions.find((item) => item.id === id) ?? null,
      workspaceUsers: async (projectId, id) =>
        sessions.filter(
          (session) =>
            session.projectId === projectId &&
            session.workspaceBinding.resourceId === id,
        ),
    },
    bindings: {
      context: async ({ projectId, sessionId }) => {
        const path = sessions.find((item) => item.id === sessionId)
          ?.workspaceBinding.path;
        return {
          source: "resource",
          ...(projectId ? { projectId } : {}),
          ...(sessionId ? { sessionId } : {}),
          ...(path ? { path } : {}),
        };
      },
      createConversation: async (projectId, binding) => {
        const id = `created-${sessions.length}`;
        sessions.push(
          conversation(
            id,
            projectId!,
            resource(binding.resourceId, binding.path),
          ),
        );
        return { sessionId: id };
      },
    },
  };
  return catalog;
}

it("uses the deepest registered local workspace and selects its current conversation", async () => {
  const parent = resource("parent", join(directory, "project"));
  const worktree = resource("nested", join(parent.path, "release"));
  const neighbour = resource(
    "neighbour",
    join(parent.path, "release-candidate"),
  );
  const file = join(worktree.path, "main.ts");
  await mkdir(worktree.path, { recursive: true });
  await writeFile(file, "");
  const navigate = createWorkspaceFileNavigation(
    fixture(
      [project("main", parent), project("other", neighbour)],
      [parent, worktree, neighbour],
      [
        conversation("recent", "main", worktree),
        conversation("old", "main", worktree),
      ],
    ),
  );
  await expect(navigate(file, context("main", parent.path))).resolves.toEqual({
    projectId: "main",
    sessionId: "recent",
    workspacePath: worktree.path,
    path: file,
  });
  const aliasFile = join(worktree.path, "linked.ts");
  const resolvedPath = await realpath(file);
  vi.mocked(realpath).mockResolvedValueOnce(resolvedPath);
  await expect(
    navigate(aliasFile, context("main", worktree.path)),
  ).resolves.toEqual({
    path: resolvedPath,
  });
});

it("ignores a stale active binding when an alias points into an owned nested workspace", async () => {
  const root = resource("root", join(directory, "root"));
  const nested = resource("nested", join(root.path, "nested"));
  const alias = join(root.path, "alias");
  const file = join(nested.path, "source.ts");
  await mkdir(nested.path, { recursive: true });
  await writeFile(file, "fixture");
  const resolvedPath = await realpath(file);
  const stale = conversation("stale", "source", { ...nested, path: root.path });
  const current = conversation("nested-session", "owner", nested);
  const catalog = fixture(
    [project("source", root), project("owner", nested)],
    [root, nested],
    [stale, current],
  );
  const create = vi.spyOn(catalog.bindings, "createConversation");
  vi.mocked(realpath).mockResolvedValueOnce(resolvedPath);
  await expect(
    createWorkspaceFileNavigation(catalog)(
      join(alias, "source.ts"),
      context("source", root.path),
    ),
  ).resolves.toEqual({
    projectId: "owner",
    sessionId: "nested-session",
    workspacePath: nested.path,
    path: resolvedPath,
  });
  expect(create).not.toHaveBeenCalled();
});

it("discovers a registered Git worktree despite a stale active binding", async () => {
  const root = resource("root", join(directory, "root"));
  const source = resource("source", join(directory, "source"));
  const worktree = resource("registered", join(directory, "worktree"));
  await mkdir(worktree.path);
  const stale = conversation("stale", "source", {
    ...worktree,
    path: source.path,
  });
  const catalog = fixture(
    [project("owner", root), project("source", source)],
    [root, source, worktree],
    [stale],
  );
  catalog.worktrees = async (id, paths) => ({
    bindings:
      id === "owner" && paths.includes(worktree.path)
        ? [
            {
              path: worktree.path,
              worktree: { name: "worktree", primary: false },
            },
          ]
        : [],
  });
  await expect(
    createWorkspaceFileNavigation(catalog)(
      worktree.path,
      context("source", source.path),
    ),
  ).resolves.toEqual({
    projectId: "owner",
    sessionId: "created-1",
    workspacePath: worktree.path,
    path: await realpath(worktree.path),
  });
});

it("creates one conversation for simultaneous opens in a registered Git worktree", async () => {
  const parent = resource("project", join(directory, "project"));
  const worktree = resource("registered", join(directory, "worktree"));
  await mkdir(worktree.path);
  const catalog = fixture([project("main", parent)], [parent, worktree], []);
  catalog.worktrees = async (id, paths) => ({
    bindings:
      id === "main" && paths.includes(worktree.path)
        ? [
            {
              path: worktree.path,
              worktree: { name: "worktree", primary: false },
            },
          ]
        : [],
  });
  const create = vi.spyOn(catalog.bindings, "createConversation");
  const navigate = createWorkspaceFileNavigation(catalog);
  const result = await Promise.all([
    navigate(worktree.path, context("main", parent.path)),
    navigate(worktree.path, context("main", parent.path)),
  ]);
  expect(result.map((item) => item?.sessionId)).toEqual([
    "created-0",
    "created-0",
  ]);
  expect(create).toHaveBeenCalledOnce();
});

it("continues a concurrent file open when the first request is cancelled before creating the conversation", async () => {
  const source = resource("source", "ssh://ssh-a/home/source");
  const target = resource("target", "ssh://ssh-a/home/target");
  const catalog = fixture([project("target", target, "ssh")], [target], []);
  const users = catalog.conversations.workspaceUsers;
  const lookupStarted = deferred();
  const finishLookup = deferred();
  catalog.conversations.workspaceUsers = async (...args) => {
    lookupStarted.resolve();
    await finishLookup.promise;
    return users(...args);
  };
  const create = vi.spyOn(catalog.bindings, "createConversation");
  const navigate = createWorkspaceFileNavigation(catalog);
  const controller = new AbortController();
  const cause = new Error("The first file open was cancelled");
  const scope = context("source", source.path);
  const first = navigate(`${target.path}/first.ts`, {
    ...scope,
    signal: controller.signal,
  });
  const stopped = expect(first).rejects.toBe(cause);
  await lookupStarted.promise;
  const second = navigate(`${target.path}/second.ts`, scope);
  const surviving = expect(second).resolves.toMatchObject({
    sessionId: "created-0",
    path: `${target.path}/second.ts`,
  });
  await setImmediate();
  controller.abort(cause);
  finishLookup.resolve();
  await Promise.all([stopped, surviving]);
  expect(create).toHaveBeenCalledOnce();
});

it("cancels only the originating file open while conversation creation is already in flight", async () => {
  const source = resource("source", "ssh://ssh-a/home/source");
  const target = resource("target", "ssh://ssh-a/home/target");
  const catalog = fixture([project("target", target, "ssh")], [target], []);
  const create = catalog.bindings.createConversation;
  const creationStarted = deferred();
  const finishCreation = deferred();
  catalog.bindings.createConversation = vi.fn(async (projectId, binding) => {
    creationStarted.resolve();
    await finishCreation.promise;
    return create(projectId, binding);
  });
  const navigate = createWorkspaceFileNavigation(catalog);
  const controller = new AbortController();
  const cause = new Error("The first file open was cancelled");
  const scope = context("source", source.path);
  const first = navigate(`${target.path}/first.ts`, {
    ...scope,
    signal: controller.signal,
  });
  let stoppedWaiting = false;
  const stopped = expect(first)
    .rejects.toBe(cause)
    .then(() => {
      stoppedWaiting = true;
    });
  await creationStarted.promise;
  controller.abort(cause);
  const second = navigate(`${target.path}/second.ts`, scope);
  const surviving = expect(second).resolves.toMatchObject({
    sessionId: "created-0",
    path: `${target.path}/second.ts`,
  });
  try {
    await setImmediate();
    expect(stoppedWaiting).toBe(true);
    expect(catalog.bindings.createConversation).toHaveBeenCalledOnce();
  } finally {
    finishCreation.resolve();
  }
  await Promise.all([stopped, surviving]);
  expect(catalog.bindings.createConversation).toHaveBeenCalledOnce();
});

it.skipIf(process.platform !== "win32")(
  "opens the deepest WSL worktree across UNC aliases",
  async () => {
    const parent = resource("parent", "\\\\wsl.localhost\\Debian\\home\\repo");
    const child = resource("child", "\\\\wsl$\\debian\\home\\repo\\src");
    const file = `${parent.path}\\src\\a.ts`;
    vi.mocked(realpath).mockResolvedValueOnce(file);
    const navigate = createWorkspaceFileNavigation(
      fixture(
        [project("parent", parent), project("child", child)],
        [parent, child],
        [conversation("child-session", "child", child)],
      ),
    );
    await expect(
      navigate(file, context("parent", parent.path)),
    ).resolves.toEqual({
      projectId: "child",
      sessionId: "child-session",
      workspacePath: child.path,
      path: `${child.path}\\a.ts`,
    });
  },
);

it.skipIf(process.platform !== "win32")(
  "distinguishes Linux directory case and WSL distributions",
  async () => {
    const upper = resource("upper", "\\\\wsl.localhost\\Debian\\home\\Repo");
    const lower = resource("lower", "\\\\wsl.localhost\\Debian\\home\\repo");
    const other = resource("other", "\\\\wsl.localhost\\Ubuntu\\home\\repo");
    const file = `${lower.path}\\a.ts`;
    vi.mocked(realpath).mockResolvedValueOnce(file);
    const navigate = createWorkspaceFileNavigation(
      fixture(
        [
          project("upper", upper),
          project("other", other),
          project("lower", lower),
        ],
        [upper, other, lower],
        [conversation("lower-session", "lower", lower)],
      ),
    );
    await expect(navigate(file, context("upper", upper.path))).resolves.toEqual(
      {
        projectId: "lower",
        sessionId: "lower-session",
        workspacePath: lower.path,
        path: file,
      },
    );
  },
);

it("resolves a same-connection SSH workspace even when other hosts have the identical path", async () => {
  const source = resource("source", "ssh://ssh-a/home/source");
  const right = resource("right", "ssh://ssh-a/home/repo");
  const wrong = resource("wrong", "ssh://ssh-b/home/repo");
  const file = "ssh://ssh-a/home/repo/src/a.ts";
  const navigate = createWorkspaceFileNavigation(
    fixture(
      [
        project("source", source, "ssh"),
        project("right", right, "ssh"),
        project("wrong", wrong, "ssh"),
      ],
      [source, right, wrong],
      [
        conversation("wrong-session", "wrong", wrong),
        conversation("right-session", "right", right),
      ],
    ),
  );
  await expect(navigate(file, context("source", source.path))).resolves.toEqual(
    {
      projectId: "right",
      sessionId: "right-session",
      workspacePath: right.path,
      path: file,
    },
  );
  await expect(
    navigate(wrong.path, context("source", source.path)),
  ).resolves.toBeUndefined();
  await expect(
    navigate(file, context("local", directory)),
  ).resolves.toBeUndefined();
});

it("uses the registered SSH worktree containing the canonical target of a link", async () => {
  const source = resource("source", "ssh://ssh-a/home/source");
  const target = resource("target", "ssh://ssh-a/home/target");
  const link = `${source.path}/linked.ts`;
  const file = `${target.path}/a.ts`;
  remoteRealpath.mockResolvedValueOnce(file);
  const navigate = createWorkspaceFileNavigation(
    fixture(
      [project("source", source, "ssh"), project("target", target, "ssh")],
      [source, target],
      [conversation("target-session", "target", target)],
    ),
  );
  await expect(navigate(link, context("source", source.path))).resolves.toEqual(
    {
      projectId: "target",
      sessionId: "target-session",
      workspacePath: target.path,
      path: file,
    },
  );
  expect(remoteRealpath).toHaveBeenCalledExactlyOnceWith(link);
});

it("does not retarget an SSH file open when canonical lookup fails or changes connections", async () => {
  const source = resource("source", "ssh://ssh-a/home/source");
  const target = resource("target", "ssh://ssh-a/home/target");
  const other = resource("other", "ssh://ssh-b/home/target");
  const catalog = fixture(
    [project("target", target, "ssh"), project("other", other, "ssh")],
    [target, other],
    [],
  );
  const create = vi.spyOn(catalog.bindings, "createConversation");
  const navigate = createWorkspaceFileNavigation(catalog);
  const scope = context("source", source.path);
  const file = `${target.path}/a.ts`;
  remoteRealpath.mockResolvedValueOnce(`${other.path}/a.ts`);
  await expect(navigate(file, scope)).resolves.toBeUndefined();
  remoteRealpath.mockRejectedValueOnce(new Error("Remote path unavailable"));
  await expect(navigate(file, scope)).resolves.toBeUndefined();
  expect(create).not.toHaveBeenCalled();
});

it("opens a registered worktree whose only conversation is archived in a fresh conversation", async () => {
  const source = resource("source", "ssh://ssh-a/home/source");
  const root = resource("root", "ssh://ssh-a/home/repo");
  const target = resource("target", `${root.path}/release`);
  const file = `${target.path}/a.ts`;
  const archived = {
    ...conversation("archived", "repo", target),
    archived: true,
  };
  const deleted = {
    ...conversation("deleted", "source", target),
    archived: true,
    deletedAt: "2026-01-01T00:00:00Z",
  };
  const stale = {
    ...conversation("stale", "source", { ...target, path: `${root.path}/old` }),
    archived: true,
  };
  const catalog = fixture(
    [project("source", source, "ssh"), project("repo", root, "ssh")],
    [source, root, target],
    [conversation("root-session", "repo", root), archived, deleted, stale],
  );
  const navigate = createWorkspaceFileNavigation(catalog);
  await expect(navigate(file, context("source", source.path))).resolves.toEqual(
    {
      projectId: "repo",
      sessionId: "created-4",
      workspacePath: target.path,
      path: file,
    },
  );
});

it("does not use an archived binding to override a current worktree owner", async () => {
  const root = resource("root", "ssh://ssh-a/home/repo");
  const target = resource("target", `${root.path}/release`);
  const archived = {
    ...conversation("archived", "previous", target),
    archived: true,
  };
  const current = conversation("current", "owner", target);
  const catalog = fixture(
    [project("previous", root, "ssh"), project("owner", target, "ssh")],
    [root, target],
    [archived, current],
  );
  const file = `${target.path}/a.ts`;
  const navigate = createWorkspaceFileNavigation(catalog);
  await expect(navigate(file, context("previous", root.path))).resolves.toEqual(
    {
      projectId: "owner",
      sessionId: "current",
      workspacePath: target.path,
      path: file,
    },
  );
});

it("does not navigate to an unlisted project or guess between equal owners", async () => {
  const target = resource("target", "ssh://ssh-a/home/repo");
  const scope = context("source", "ssh://ssh-a/home/source");
  const catalog = fixture(
    [],
    [target],
    [conversation("private", "unlisted", target)],
  );
  await expect(
    createWorkspaceFileNavigation(catalog)(target.path, scope),
  ).resolves.toBeUndefined();
  catalog.projects = async () => [
    project("a", target, "ssh"),
    project("b", target, "ssh"),
  ];
  await expect(
    createWorkspaceFileNavigation(catalog)(target.path, scope),
  ).resolves.toBeUndefined();
});
