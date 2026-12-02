import { realpath } from "@yomni/plugin-sdk/workspace-fs";
import { isRemotePath, resolve } from "@yomni/plugin-sdk/workspace-path";
import type {
  SessionId,
  ConversationWorkspaceBinding,
  WorkspaceBindingSnapshot,
  WorkspaceUse,
} from "@yomni/contracts";
import type { ConversationWorkflowOperations } from "@yomni/contracts/conversation-workflow";
type ConversationService = Pick<
  ConversationWorkflowOperations,
  "get" | "workspaceUsersByPath" | "setWorkspaceBinding" | "create"
> & Partial<Pick<ConversationWorkflowOperations, "getSummary">>;
import type { WorkspaceResourceClient } from "@yomni/plugin-sdk/workspace-resources";
import { HostError } from "./workspace-error";

const samePath = (left: string, right: string) =>
  process.platform === "win32" && !isRemotePath(left) && !isRemotePath(right)
    ? resolve(left).toLowerCase() === resolve(right).toLowerCase()
    : resolve(left) === resolve(right);
const activeRun = (status?: string) =>
  status !== undefined &&
  ["starting", "running", "pause-requested", "paused"].includes(status);

/** Coordinates conversation bindings; resource ownership stays with providers. */
export class WorkspaceBindingService {
  private queue = Promise.resolve();
  private readonly removing = new Map<string, string>();
  private readonly listeners = new Set<
    (projectId: string | undefined) => void
  >();

  constructor(
    private readonly conversations: ConversationService,
    private readonly resources: Pick<WorkspaceResourceClient, "resolve">,
    private readonly activeNativeBinding: (
      sessionId: string,
    ) => Promise<boolean> = async () => false,
  ) {}

  async close(): Promise<void> {
    await this.queue;
    this.listeners.clear();
    this.removing.clear();
  }
  onChanged(listener: (projectId: string | undefined) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(projectId: string | undefined): void {
    for (const listener of this.listeners) listener(projectId);
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation, operation);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private pathKey(path: string): string {
    const absolute = resolve(path);
    return process.platform === "win32" && !isRemotePath(path)
      ? absolute.toLowerCase()
      : absolute;
  }

  private async available(path: string): Promise<string> {
    if (this.removing.has(this.pathKey(path)))
      throw new HostError(
        "CONFLICT",
        "conversation-workspace",
        "Workspace removal is in progress. Try again shortly.",
        true,
      );
    try {
      const actual = await realpath(path);
      if (samePath(actual, path)) return actual;
    } catch {
      /* The provider may have removed the directory. */
    }
    throw new HostError(
      "INVALID_STATE",
      "conversation-workspace",
      "The workspace directory is unavailable. Select it again.",
      false,
    );
  }

  async resolveBinding(
    _projectId: string | undefined,
    resourceId: string,
    _savedPath: string,
  ): Promise<string> {
    const resource = await this.resources.resolve(resourceId);
    return this.available(resource.path);
  }

  ensure(
    projectId: string | undefined,
    sessionId: string,
    create: () => Promise<ConversationWorkspaceBinding>,
  ): Promise<ConversationWorkspaceBinding> {
    return this.serialize(async () => {
      const id = sessionId as SessionId;
      const conversation = await (this.conversations.getSummary?.(id) ?? this.conversations.get(id));
      if (
        !conversation ||
        conversation.deletedAt ||
        conversation.projectId !== projectId
      )
        throw new Error(
          "The conversation is unavailable. Refresh and try again.",
        );
      if (conversation.workspaceBinding) {
        const binding = conversation.workspaceBinding;
        return {
          resourceId: binding.resourceId,
          path: await this.resolveBinding(
            projectId,
            binding.resourceId,
            binding.path,
          ),
        };
      }
      const binding = await create();
      await this.conversations.setWorkspaceBinding(
        sessionId as SessionId,
        projectId,
        binding,
      );
      this.emit(projectId);
      return binding;
    });
  }

  private async use(
    projectId: string | undefined,
    path: string,
  ): Promise<WorkspaceUse> {
    const sessions = await this.conversations.workspaceUsersByPath(
      projectId,
      path,
    );
    return {
      path,
      sessions: sessions.map((item) => item.id),
      busy: sessions.some((item) => activeRun(item.run?.status)),
    };
  }

  async snapshot(
    projectId: string | undefined,
    paths: readonly string[],
    sessionId?: string,
  ): Promise<WorkspaceBindingSnapshot> {
    const id = sessionId as SessionId | undefined;
    const session = id
      ? await (this.conversations.getSummary?.(id) ?? this.conversations.get(id))
      : undefined;
    if (sessionId && (!session || session.projectId !== projectId))
      throw new HostError(
        "NOT_FOUND",
        "conversation-workspace",
        "The conversation is unavailable. Refresh and try again.",
        false,
      );
    return {
      ...(session?.workspaceBinding
        ? { current: session.workspaceBinding }
        : {}),
      usage: await Promise.all(paths.map((path) => this.use(projectId, path))),
    };
  }

  bind(
    projectId: string | undefined,
    sessionId: string,
    resource?: { resourceId: string; path: string },
  ): Promise<void> {
    return this.serialize(async () => {
      if (await this.activeNativeBinding(sessionId))
        throw new HostError(
          "CONFLICT",
          "conversation-workspace",
          "Close this conversation's terminal before changing its workspace.",
          true,
        );
      const binding = resource
        ? {
            resourceId: resource.resourceId,
            path: await this.resolveBinding(
              projectId,
              resource.resourceId,
              resource.path,
            ),
          }
        : undefined;
      await this.conversations.setWorkspaceBinding(
        sessionId as SessionId,
        projectId,
        binding,
      );
      this.emit(projectId);
    });
  }

  createConversation(
    projectId: string | undefined,
    resource: { resourceId: string; path: string },
  ): Promise<{ sessionId: string }> {
    return this.serialize(async () => {
      const binding = {
        resourceId: resource.resourceId,
        path: await this.resolveBinding(
          projectId,
          resource.resourceId,
          resource.path,
        ),
      };
      const conversation = await this.conversations.create(projectId);
      await this.conversations.setWorkspaceBinding(
        conversation.id,
        projectId,
        binding,
      );
      this.emit(projectId);
      return { sessionId: conversation.id };
    });
  }

  prepareRemoval(
    projectId: string | undefined,
    path: string,
    owner: string,
  ): Promise<void> {
    return this.serialize(async () => {
      const key = this.pathKey(path);
      if (this.removing.has(key))
        throw new HostError(
          "CONFLICT",
          "conversation-workspace",
          "Workspace removal is in progress. Try again shortly.",
          true,
        );
      if (
        (await this.conversations.workspaceUsersByPath(projectId, path)).length
      )
        throw new HostError(
          "CONFLICT",
          "conversation-workspace",
          "Move conversations to another workspace before removing this directory.",
          true,
        );
      this.removing.set(key, owner);
      this.emit(projectId);
    });
  }

  finishRemoval(
    projectId: string | undefined,
    path: string,
    owner: string,
  ): Promise<void> {
    return this.serialize(async () => {
      const key = this.pathKey(path);
      if (this.removing.get(key) !== owner)
        throw new HostError(
          "INVALID_STATE",
          "conversation-workspace",
          "Workspace removal changed. Refresh and try again.",
          false,
        );
      this.removing.delete(key);
      this.emit(projectId);
    });
  }

  cancelRemoval(
    projectId: string | undefined,
    path: string,
    owner: string,
  ): Promise<void> {
    return this.finishRemoval(projectId, path, owner);
  }
}
