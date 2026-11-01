import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import type {
  SessionId,
  WorkspaceBindingSnapshot,
  WorkspaceUse,
} from "@anypal/contracts";
import type { ProjectAccess as ProjectService } from "../projects/project-client";
import type { ConversationService } from "./conversation-service";
import type { WorkspaceResourceClient } from "@anypal/plugin-sdk/workspace-resources";
import { HostError } from "../infrastructure/host-error";

const samePath = (left: string, right: string) =>
  process.platform === "win32"
    ? resolve(left).toLowerCase() === resolve(right).toLowerCase()
    : resolve(left) === resolve(right);
const activeRun = (status?: string) =>
  status !== undefined &&
  ["starting", "running", "pause-requested", "paused"].includes(status);

/** Coordinates conversation bindings; resource ownership stays with providers. */
export class WorkspaceBindingService {
  private queue = Promise.resolve();
  private readonly removing = new Map<string, string>();
  private readonly listeners = new Set<(projectId: string) => void>();
  private activeTerminal: (sessionId: string) => boolean = () => false;

  constructor(
    private readonly projects: ProjectService,
    private readonly conversations: ConversationService,
    private readonly resources: Pick<WorkspaceResourceClient, "resolve">,
  ) {}

  setTerminalGuard(guard: (sessionId: string) => boolean): void {
    this.activeTerminal = guard;
  }

  onChanged(listener: (projectId: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(projectId: string): void {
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
    return process.platform === "win32" ? absolute.toLowerCase() : absolute;
  }

  private async available(path: string): Promise<string> {
    if (this.removing.has(this.pathKey(path)))
      throw new HostError(
        "CONFLICT",
        "conversation-workspace",
        "工作区正在移除，请稍后重试",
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
      "工作区目录不可用，请重新选择",
      false,
    );
  }

  async resolveBinding(
    _projectId: string,
    resourceId: string,
    _savedPath: string,
  ): Promise<string> {
    const resource = await this.resources.resolve(resourceId);
    return this.available(resource.path);
  }

  private async use(projectId: string, path: string): Promise<WorkspaceUse> {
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
    projectId: string,
    paths: readonly string[],
    sessionId?: string,
  ): Promise<WorkspaceBindingSnapshot> {
    if (projectId !== "independent") this.projects.get(projectId);
    const session = sessionId
      ? await this.conversations.get(sessionId as SessionId)
      : undefined;
    if (sessionId && (!session || session.projectId !== projectId))
      throw new HostError(
        "NOT_FOUND",
        "conversation-workspace",
        "对话不存在",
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
    projectId: string,
    sessionId: string,
    resource?: { resourceId: string; path: string },
  ): Promise<void> {
    return this.serialize(async () => {
      if (projectId !== "independent") this.projects.get(projectId);
      if (this.activeTerminal(sessionId))
        throw new HostError(
          "CONFLICT",
          "conversation-workspace",
          "请先关闭此对话的终端，再切换工作区",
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
    projectId: string,
    resource: { resourceId: string; path: string },
  ): Promise<{ sessionId: string }> {
    return this.serialize(async () => {
      if (projectId !== "independent") this.projects.get(projectId);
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
    projectId: string,
    path: string,
    owner: string,
  ): Promise<void> {
    return this.serialize(async () => {
      if (projectId !== "independent") this.projects.get(projectId);
      const key = this.pathKey(path);
      if (this.removing.has(key))
        throw new HostError(
          "CONFLICT",
          "conversation-workspace",
          "工作区正在移除，请稍后重试",
          true,
        );
      if (
        (await this.conversations.workspaceUsersByPath(projectId, path)).length
      )
        throw new HostError(
          "CONFLICT",
          "conversation-workspace",
          "仍有对话使用此工作区，请先切换这些对话",
          true,
        );
      this.removing.set(key, owner);
      this.emit(projectId);
    });
  }

  finishRemoval(projectId: string, path: string, owner: string): Promise<void> {
    return this.serialize(async () => {
      const key = this.pathKey(path);
      if (this.removing.get(key) !== owner)
        throw new HostError(
          "INVALID_STATE",
          "conversation-workspace",
          "工作区移除状态已改变",
          false,
        );
      this.removing.delete(key);
      this.emit(projectId);
    });
  }

  cancelRemoval(projectId: string, path: string, owner: string): Promise<void> {
    return this.finishRemoval(projectId, path, owner);
  }
}
