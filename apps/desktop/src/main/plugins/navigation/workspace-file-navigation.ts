import { realpath } from "node:fs/promises";
import type { Project, SessionId, ToolContext } from "@yomni/contracts";
import type { ProjectWorktreeIdentities } from "@yomni/contracts/worktrees";
import type { WorkspaceResource } from "@yomni/contracts/workspace-resources";
import {
  isAbsolute,
  isRemotePath,
  relative,
  remotePath,
} from "@yomni/plugin-sdk/workspace-path";
import type { ConversationWorkspaceClient } from "@yomni/plugin-sdk/workspace-bindings";
import type { ConversationService } from "../../services/conversation-service";

export interface WorkspaceFileDestination {
  path: string;
  workspacePath: string;
  projectId: string;
  sessionId: string;
}

interface WorkspaceNavigationCatalog {
  projects(signal: AbortSignal): Promise<readonly Project[]>;
  resources(signal: AbortSignal): Promise<readonly WorkspaceResource[]>;
  worktrees(
    projectId: string,
    paths: string[],
    signal: AbortSignal,
  ): Promise<ProjectWorktreeIdentities>;
  conversations: Pick<
    ConversationService,
    "catalog" | "getSummary" | "workspaceUsers"
  >;
  bindings: Pick<ConversationWorkspaceClient, "context" | "createConversation">;
}

export function sameFileExecutionHost(left: string, right: string): boolean {
  const connection = (path: string) =>
    isRemotePath(path) ? remotePath(path).profileId : undefined;
  return connection(left) === connection(right);
}

function within(root: string, path: string): boolean {
  if (!sameFileExecutionHost(root, path)) return false;
  const suffix = relative(root, path);
  return !isAbsolute(suffix) && suffix !== ".." && !/^\.\.[/\\]/.test(suffix);
}

function samePath(left: string, right: string): boolean {
  return sameFileExecutionHost(left, right) && relative(left, right) === "";
}

type Conversation = Awaited<ReturnType<ConversationService["catalog"]>>[number];
const available = (item: Conversation) =>
  !item.archived && !item.deletedAt && !item.hidden && !item.sideConversation;

/** Resolve a registered directory by its longest matching ancestor and owning project. */
export function createWorkspaceFileNavigation(
  catalog: WorkspaceNavigationCatalog,
) {
  const pending = new Map<string, Promise<{ sessionId: string }>>();

  async function sessionFor(
    projectId: string,
    resource: WorkspaceResource,
    signal: AbortSignal,
  ) {
    const key = JSON.stringify([projectId, resource.id]);
    const current = pending.get(key);
    if (current) return current;
    const operation = (async () => {
      const sessions = await catalog.conversations.workspaceUsers(
        projectId,
        resource.id,
      );
      const existing = sessions
        .filter(available)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      for (const { id } of existing) {
        if (await checkedWorkspace(projectId, id, resource, signal))
          return { sessionId: id };
      }
      signal.throwIfAborted();
      return catalog.bindings.createConversation(
        projectId,
        { resourceId: resource.id, path: resource.path },
        { signal },
      );
    })().finally(() => pending.delete(key));
    pending.set(key, operation);
    return operation;
  }

  return async (
    input: string,
    context: ToolContext,
  ): Promise<WorkspaceFileDestination | undefined> => {
    const { signal, workspacePath: sourcePath } = context;
    if (!sourcePath || !sameFileExecutionHost(sourcePath, input)) return;
    const path = isRemotePath(input)
      ? input
      : await realpath(input).catch(() => undefined);
    if (!path) return;
    signal.throwIfAborted();
    const entries = await Promise.all([
      catalog.projects(signal),
      catalog.resources(signal),
      catalog.conversations.catalog(),
    ]).catch(() => undefined);
    signal.throwIfAborted();
    if (!entries) return;
    const [projects, resources, sessions] = entries;
    const projectIds = new Set(projects.map((project) => project.id));
    const activeSessions = sessions.filter(
      (item) => available(item) && projectIds.has(item.projectId),
    );
    const candidates = resources.filter((resource) =>
      within(resource.path, path),
    );
    candidates.sort((a, b) => b.path.length - a.path.length);
    const unbound = candidates.filter(
      (resource) =>
        !isRemotePath(resource.path) &&
        !projects.some((project) => project.resourceId === resource.id) &&
        !activeSessions.some(
          (session) => session.workspaceBinding?.resourceId === resource.id,
        ),
    );
    // Registered Git worktrees can be selected before they have a conversation.
    const discovered = unbound.length
      ? await Promise.all(
          projects
            .filter((project) => project.source === "local")
            .map(async (project) => ({
              projectId: project.id,
              bindings: (
                await catalog
                  .worktrees(
                    project.id,
                    unbound.map((resource) => resource.path),
                    signal,
                  )
                  .catch(() => ({ bindings: [] }))
              ).bindings,
            })),
        )
      : [];
    signal.throwIfAborted();

    for (const resource of candidates) {
      const bound = activeSessions.filter(
        (session) => session.workspaceBinding?.resourceId === resource.id,
      );
      const roots = projects.filter(
        (project) =>
          project.resourceId === resource.id &&
          samePath(project.path, resource.path),
      );
      const owners = new Set([
        ...bound.map((session) => session.projectId),
        ...roots.map((project) => project.id),
        ...discovered
          .filter(({ bindings }) =>
            bindings.some(({ path: root }) => samePath(root, resource.path)),
          )
          .map(({ projectId }) => projectId),
      ]);
      if (!owners.size) continue;
      const projectId =
        context.projectId && owners.has(context.projectId)
          ? context.projectId
          : owners.size === 1
            ? [...owners][0]
            : undefined;
      if (
        !projectId ||
        (projectId === context.projectId && samePath(sourcePath, resource.path))
      )
        return;
      const existing = activeSessions
        .filter(
          (session) =>
            session.projectId === projectId &&
            (session.workspaceBinding?.resourceId === resource.id ||
              (!session.workspaceBinding &&
                roots.some((project) => project.id === projectId))),
        )
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      for (const session of existing) {
        const workspacePath = await checkedWorkspace(
          projectId,
          session.id,
          resource,
          signal,
        );
        if (workspacePath)
          return { projectId, sessionId: session.id, workspacePath, path };
      }
      const { sessionId } = await sessionFor(projectId, resource, signal);
      const workspacePath = await checkedWorkspace(
        projectId,
        sessionId as SessionId,
        resource,
        signal,
      );
      if (workspacePath) return { projectId, sessionId, workspacePath, path };
      return;
    }
  };

  async function checkedWorkspace(
    projectId: string,
    sessionId: SessionId,
    resource: WorkspaceResource,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    const session = await catalog.conversations.getSummary(sessionId);
    if (!session || !available(session) || session.projectId !== projectId)
      return;
    const workspace = await catalog.bindings
      .context({ projectId, sessionId }, { signal })
      .catch(() => undefined);
    signal.throwIfAborted();
    if (workspace?.path && samePath(workspace.path, resource.path))
      return workspace.path;
  }
}
