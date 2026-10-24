import { randomUUID } from "node:crypto";
import { execFile } from "@pal/plugin-sdk/workspace-process";
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import type { WorkspaceResource, SessionId } from "@pal/contracts";
import type { ProjectService } from "../projects/project-service";
import type { ConversationService } from "./conversation-service";
import { readJson, writeJson } from "../infrastructure/atomic-json";
import { HostError } from "../infrastructure/host-error";

interface ResourceRecord extends Omit<
  WorkspaceResource,
  "sessions" | "busy" | "status"
> {
  readonly gitCommonDir: string;
}
interface ResourceStore {
  readonly version: 1;
  readonly items: readonly ResourceRecord[];
}
const execute = promisify(execFile);
const samePath = (left: string, right: string) =>
  process.platform === "win32"
    ? resolve(left).toLowerCase() === resolve(right).toLowerCase()
    : resolve(left) === resolve(right);
const activeRun = (status?: string) =>
  status !== undefined &&
  ["starting", "running", "pause-requested", "paused"].includes(status);

/** Registers reusable workspaces independently of the plugin that created them. */
export class WorkspaceResourceService {
  private state: ResourceStore = { version: 1, items: [] };
  private queue = Promise.resolve();
  private readonly listeners = new Set<(projectId: string) => void>();
  private activeTerminal: (sessionId: string) => boolean = () => false;

  constructor(
    private readonly path: string,
    private readonly projects: ProjectService,
    private readonly conversations: ConversationService,
  ) {}

  async initialize(): Promise<void> {
    const loaded = await readJson<ResourceStore>(this.path, {
      version: 1,
      items: [],
    });
    if (loaded.version !== 1 || !Array.isArray(loaded.items))
      throw new Error("Invalid workspace resource registry");
    this.state = loaded;
    if (loaded.items.some((item) => item.removing)) {
      const recovered: ResourceRecord[] = [];
      for (const item of loaded.items) {
        if (!item.removing) {
          recovered.push(item);
          continue;
        }
        try {
          await realpath(item.path);
          recovered.push({ ...item, removing: false });
        } catch {
          // Git removal completed before the provider could acknowledge it.
        }
      }
      await writeJson(this.path, {
        version: 1,
        items: recovered,
      } satisfies ResourceStore);
      this.state = { version: 1, items: recovered };
    }
  }

  setTerminalGuard(guard: (sessionId: string) => boolean): void {
    this.activeTerminal = guard;
  }

  onChanged(listener: (projectId: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private async save(
    items: readonly ResourceRecord[],
    projectId: string,
  ): Promise<void> {
    const next: ResourceStore = { version: 1, items };
    await writeJson(this.path, next);
    this.state = next;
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

  private async git(cwd: string, ...args: string[]): Promise<string> {
    const result = await execute("git", ["-C", cwd, ...args], {
      timeout: 15000,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    });
    return result.stdout;
  }

  private async identity(
    path: string,
  ): Promise<{ root: string; common: string }> {
    const root = await realpath(
      (await this.git(path, "rev-parse", "--show-toplevel")).trim(),
    );
    const common = await realpath(
      resolve(
        root,
        (await this.git(root, "rev-parse", "--git-common-dir")).trim(),
      ),
    );
    return { root, common };
  }

  private record(projectId: string, id: string): ResourceRecord {
    const record = this.state.items.find(
      (item) => item.id === id && item.projectId === projectId,
    );
    if (!record)
      throw new HostError(
        "NOT_FOUND",
        "workspace-resource",
        "工作区不可用，请刷新列表",
        false,
      );
    return record;
  }

  private async view(record: ResourceRecord): Promise<WorkspaceResource> {
    const sessions = await this.conversations.workspaceUsers(
      record.projectId,
      record.id,
    );
    let status: WorkspaceResource["status"] = "missing";
    if (record.removing) status = "removing";
    else {
      try {
        const actual = await this.identity(record.path);
        if (
          samePath(actual.root, record.path) &&
          samePath(actual.common, record.gitCommonDir)
        )
          status = "ready";
      } catch {
        /* The directory may have been removed outside PAL. */
      }
    }
    return {
      id: record.id,
      projectId: record.projectId,
      kind: record.kind,
      label: record.label,
      path: record.path,
      owner: record.owner,
      status,
      ...(record.removing ? { removing: true } : {}),
      sessions: sessions.map((item) => item.id),
      busy: sessions.some((item) => activeRun(item.run?.status)),
    };
  }

  async list(projectId: string): Promise<readonly WorkspaceResource[]> {
    this.projects.get(projectId);
    return Promise.all(
      this.state.items
        .filter((item) => item.projectId === projectId)
        .map((item) => this.view(item)),
    );
  }

  async get(projectId: string, id: string): Promise<WorkspaceResource> {
    return this.view(this.record(projectId, id));
  }

  register(
    input: { projectId: string; path: string; label: string },
    owner: string,
  ): Promise<WorkspaceResource> {
    return this.serialize(async () => {
      const project = this.projects.get(input.projectId);
      if (
        project.source === "ssh" ||
        input.label.trim().length < 1 ||
        input.label.length > 80
      )
        throw new HostError(
          "INVALID_STATE",
          "workspace-resource",
          "请选择本地项目并填写工作区名称",
          false,
        );
      let projectIdentity: Awaited<
        ReturnType<WorkspaceResourceService["identity"]>
      >;
      let candidate: Awaited<ReturnType<WorkspaceResourceService["identity"]>>;
      try {
        projectIdentity = await this.identity(project.path);
        candidate = await this.identity(input.path);
      } catch {
        throw new HostError(
          "INVALID_STATE",
          "workspace-resource",
          "工作树目录不可用，请检查 Git 项目",
          false,
        );
      }
      if (
        !samePath(projectIdentity.common, candidate.common) ||
        samePath(projectIdentity.root, candidate.root)
      )
        throw new HostError(
          "INVALID_STATE",
          "workspace-resource",
          "工作树不属于当前项目或与项目目录相同",
          false,
        );
      const listed = await this.git(
        projectIdentity.root,
        "worktree",
        "list",
        "--porcelain",
        "-z",
      );
      if (
        !listed
          .split("\0")
          .some(
            (field) =>
              field.startsWith("worktree ") &&
              samePath(field.slice(9), candidate.root),
          )
      )
        throw new HostError(
          "INVALID_STATE",
          "workspace-resource",
          "Git 未登记此工作树，请刷新列表",
          false,
        );
      const existing = this.state.items.find(
        (item) =>
          item.projectId === input.projectId &&
          samePath(item.path, candidate.root),
      );
      if (existing) {
        if (existing.owner !== owner)
          throw new HostError(
            "CONFLICT",
            "workspace-resource",
            "工作树已由其他插件登记",
            false,
          );
        return this.view(existing);
      }
      const record: ResourceRecord = {
        id: randomUUID(),
        projectId: input.projectId,
        kind: "git-worktree",
        label: input.label.trim(),
        path: candidate.root,
        owner,
        gitCommonDir: candidate.common,
      };
      await this.save([...this.state.items, record], input.projectId);
      return this.view(record);
    });
  }

  private async available(record: ResourceRecord): Promise<void> {
    if (record.removing)
      throw new HostError(
        "CONFLICT",
        "workspace-resource",
        "工作树正在移除，请刷新后重试",
        true,
      );
    try {
      const actual = await this.identity(record.path);
      if (
        samePath(actual.root, record.path) &&
        samePath(actual.common, record.gitCommonDir)
      )
        return;
    } catch {
      /* handled below */
    }
    throw new HostError(
      "INVALID_STATE",
      "workspace-resource",
      "工作树目录已失效，请重新创建或选择其他目录",
      false,
    );
  }

  async resolveBinding(
    projectId: string,
    id: string,
    savedPath: string,
  ): Promise<string> {
    const record = this.record(projectId, id);
    if (!samePath(record.path, savedPath))
      throw new HostError(
        "INVALID_STATE",
        "workspace-resource",
        "工作区绑定已改变，请重新选择工作树",
        false,
      );
    await this.available(record);
    return record.path;
  }

  bind(
    projectId: string,
    sessionId: string,
    resourceId?: string,
  ): Promise<WorkspaceResource | undefined> {
    return this.serialize(async () => {
      this.projects.get(projectId);
      const conversation = await this.conversations.get(sessionId as SessionId);
      if (!conversation || conversation.projectId !== projectId)
        throw new HostError(
          "NOT_FOUND",
          "workspace-resource",
          "对话不存在",
          false,
        );
      if (this.activeTerminal(sessionId))
        throw new HostError(
          "CONFLICT",
          "workspace-resource",
          "请先关闭此对话的终端，再切换工作区",
          true,
        );
      const resource = resourceId
        ? this.record(projectId, resourceId)
        : undefined;
      if (resource) await this.available(resource);
      await this.conversations.setWorkspaceBinding(
        sessionId as SessionId,
        projectId,
        resource ? { resourceId: resource.id, path: resource.path } : undefined,
      );
      for (const listener of this.listeners) listener(projectId);
      return resource ? this.view(resource) : undefined;
    });
  }

  createConversation(
    projectId: string,
    resourceId: string,
  ): Promise<{ sessionId: string }> {
    return this.serialize(async () => {
      const resource = this.record(projectId, resourceId);
      await this.available(resource);
      const conversation = await this.conversations.create(projectId);
      await this.conversations.setWorkspaceBinding(conversation.id, projectId, {
        resourceId: resource.id,
        path: resource.path,
      });
      for (const listener of this.listeners) listener(projectId);
      return { sessionId: conversation.id };
    });
  }

  prepareRemoval(projectId: string, id: string, owner: string): Promise<void> {
    return this.serialize(async () => {
      const record = this.record(projectId, id);
      if (record.owner !== owner)
        throw new HostError(
          "INVALID_STATE",
          "workspace-resource",
          "只能移除自己登记的工作区",
          false,
        );
      if ((await this.conversations.workspaceUsers(projectId, id)).length)
        throw new HostError(
          "CONFLICT",
          "workspace-resource",
          "仍有对话使用此工作树，请先切换这些对话的工作区",
          true,
        );
      await this.save(
        this.state.items.map((item) =>
          item.id === id ? { ...item, removing: true } : item,
        ),
        projectId,
      );
    });
  }

  finishRemoval(projectId: string, id: string, owner: string): Promise<void> {
    return this.serialize(async () => {
      const record = this.record(projectId, id);
      if (record.owner !== owner || !record.removing)
        throw new HostError(
          "INVALID_STATE",
          "workspace-resource",
          "工作区移除状态已改变",
          false,
        );
      await this.save(
        this.state.items.filter((item) => item.id !== id),
        projectId,
      );
    });
  }

  cancelRemoval(projectId: string, id: string, owner: string): Promise<void> {
    return this.serialize(async () => {
      const record = this.record(projectId, id);
      if (record.owner !== owner) return;
      await this.save(
        this.state.items.map((item) =>
          item.id === id ? { ...item, removing: false } : item,
        ),
        projectId,
      );
    });
  }
}
