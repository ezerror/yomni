import type { Project, SessionId, ToolContext } from "@yomni/contracts";
import type { ProjectWorktreeIdentities } from "@yomni/contracts/worktrees";
import type { WorkspaceResource } from "@yomni/contracts/workspace-resources";
import { abortable } from "@yomni/plugin-sdk";
import { realpath } from "@yomni/plugin-sdk/workspace-fs";
import {
  isAbsolute,
  isRemotePath,
  posix,
  relative,
  remotePath,
  resolve,
} from "@yomni/plugin-sdk/workspace-path";
import type { ConversationWorkspaceClient } from "@yomni/plugin-sdk/workspace-bindings";
import type { ConversationService } from "../../services/conversation-service";

interface WorkspaceFileDestination {
  path: string;
  workspacePath: string;
  projectId: string;
  sessionId: string;
}

export type WorkspaceFileTarget =
  | WorkspaceFileDestination
  | { path: string; sessionId?: never };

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

function wslPath(path: string) {
  if (process.platform !== "win32") return;
  const match =
    /^[\\/]{2}(?:wsl\.localhost|wsl\$)[\\/]([^\\/]+)([\\/].*)?$/i.exec(path);
  if (!match) return;
  return {
    distribution: match[1]!.toLowerCase(),
    guest: (match[2] ?? "/").replace(/\\/g, "/"),
  };
}

function relativeWithin(root: string, path: string): string | undefined {
  if (!sameFileExecutionHost(root, path)) return;
  const from = wslPath(root);
  const to = wslPath(path);
  if (from?.distribution !== to?.distribution) return;
  // The share and distribution are Windows names. Directories in the guest
  // need Linux path comparison so case-distinct worktrees stay separate.
  const suffix =
    from && to ? posix.relative(from.guest, to.guest) : relative(root, path);
  if (!isAbsolute(suffix) && suffix !== ".." && !/^\.\.[/\\]/.test(suffix))
    return suffix;
}

function samePath(left: string, right: string): boolean {
  return relativeWithin(left, right) === "";
}

function matchesResource(
  binding: { resourceId: string; path: string } | undefined,
  resource: WorkspaceResource,
) {
  return (
    binding?.resourceId === resource.id && samePath(binding.path, resource.path)
  );
}

type Conversation = Awaited<ReturnType<ConversationService["catalog"]>>[number];
const visible = (item: Conversation) =>
  !item.deletedAt && !item.hidden && !item.sideConversation;
const available = (item: Conversation) => visible(item) && !item.archived;

/** Resolve a registered directory by its longest matching ancestor and owning project. */
export function createWorkspaceFileNavigation(
  catalog: WorkspaceNavigationCatalog,
) {
  const pending = new Map<string, Promise<{ sessionId: string } | undefined>>();

  async function sessionFor(
    projectId: string,
    resource: WorkspaceResource,
    signal: AbortSignal,
  ) {
    const key = JSON.stringify([projectId, resource.id]);
    while (true) {
      signal.throwIfAborted();
      let operation = pending.get(key);
      if (!operation) {
        operation = (async () => {
          try {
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
          } catch (error) {
            // No conversation was created. Let another open make its own attempt.
            if (signal.aborted) return;
            throw error;
          }
          // Keep the shared write in flight until it settles, even if a waiter leaves.
          return catalog.bindings.createConversation(projectId, {
            resourceId: resource.id,
            path: resource.path,
          });
        })().finally(() => pending.delete(key));
        pending.set(key, operation);
      }
      const session = await abortable(operation, signal);
      if (session) return session;
    }
  }

  return async (
    input: string,
    context: ToolContext,
  ): Promise<WorkspaceFileTarget | undefined> => {
    const { signal, workspacePath: sourcePath } = context;
    if (!sourcePath || !sameFileExecutionHost(sourcePath, input)) return;
    signal.throwIfAborted();
    let path: string;
    try {
      path = await abortable(realpath(input), signal);
    } catch {
      signal.throwIfAborted();
      return;
    }
    if (!isAbsolute(path) || !sameFileExecutionHost(sourcePath, path)) return;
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
    const projectSessions = sessions.filter(
      (item) => visible(item) && projectIds.has(item.projectId),
    );
    const activeSessions = projectSessions.filter((item) => !item.archived);
    const candidates = resources.flatMap((resource) => {
      const suffix = relativeWithin(resource.path, path);
      return suffix === undefined ? [] : [{ resource, suffix }];
    });
    candidates.sort((a, b) => a.suffix.length - b.suffix.length);
    const unbound = candidates
      .map(({ resource }) => resource)
      .filter(
        (resource) =>
          !isRemotePath(resource.path) &&
          !projects.some((project) => matchesResource(project, resource)) &&
          !activeSessions.some((session) =>
            matchesResource(session.workspaceBinding, resource),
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

    for (const { resource, suffix } of candidates) {
      const bound = activeSessions.filter((session) =>
        matchesResource(session.workspaceBinding, resource),
      );
      const roots = projects.filter((project) =>
        matchesResource(project, resource),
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
      // Archives can establish the project for an otherwise unowned resource.
      if (!owners.size) {
        for (const {
          archived,
          projectId,
          workspaceBinding,
        } of projectSessions) {
          if (archived && matchesResource(workspaceBinding, resource))
            owners.add(projectId);
        }
      }
      if (!owners.size) continue;
      const projectId =
        context.projectId && owners.has(context.projectId)
          ? context.projectId
          : owners.size === 1
            ? [...owners][0]
            : undefined;
      if (!projectId) return;
      if (
        projectId === context.projectId &&
        samePath(sourcePath, resource.path)
      )
        return {
          path: wslPath(sourcePath) ? resolve(sourcePath, suffix) : path,
        };
      const destination = (sessionId: string, workspacePath: string) => ({
        projectId,
        sessionId,
        workspacePath,
        path: wslPath(workspacePath) ? resolve(workspacePath, suffix) : path,
      });
      const existing = activeSessions
        .filter(
          (session) =>
            session.projectId === projectId &&
            (matchesResource(session.workspaceBinding, resource) ||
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
        if (workspacePath) return destination(session.id, workspacePath);
      }
      const { sessionId } = await sessionFor(projectId, resource, signal);
      const workspacePath = await checkedWorkspace(
        projectId,
        sessionId as SessionId,
        resource,
        signal,
      );
      if (workspacePath) return destination(sessionId, workspacePath);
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
