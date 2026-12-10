import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Project, SessionId, ToolContext } from "@yomni/contracts";
import type { WorkspaceResource } from "@yomni/contracts/workspace-resources";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createWorkspaceFileNavigation } from "../src/main/plugins/navigation/workspace-file-navigation";

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "yomni-worktree-navigation-"));
});
afterEach(async () => {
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
  await expect(
    navigate(worktree.path, context("main", worktree.path)),
  ).resolves.toBeUndefined();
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
