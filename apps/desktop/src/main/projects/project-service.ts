import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import type {
  Project,
  ProjectSnapshot,
  ProjectCatalogEvent,
} from "@anypal/contracts";
import { HostError } from "../infrastructure/host-error";

export interface ProjectRepository {
  load(initial: ProjectCatalogState): Promise<ProjectCatalogState>;
  save(snapshot: ProjectCatalogState): Promise<void>;
}

/** Private persisted metadata; never exposed in the renderer's project snapshot. */
export interface ProjectCatalogState extends ProjectSnapshot {
  readonly pendingPluginCleanupIds?: readonly string[];
}

export interface WorkspaceDirectoryPort {
  ensure(path: string): Promise<string>;
  resolve(path: string): Promise<string>;
  create(parent: string, name: string): Promise<string>;
  basename(path: string): string;
  samePath(left: string, right: string): boolean;
}

/** Owns the project catalog only. Removing a record never removes user files. */
export class ProjectService {
  private revision = 0;
  private readonly listeners = new Set<(event: ProjectCatalogEvent) => void>();
  onChanged(listener: (event: ProjectCatalogEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  versionedSnapshot(): ProjectCatalogEvent {
    return { revision: this.revision, snapshot: this.snapshot() };
  }
  /** Virtual navigation scope, not a shared execution workspace. */
  private get independent(): Project {
    return {
      id: "independent",
      name: "独立对话",
      source: "builtin",
      path: join(
        dirname(
          this.state.items.find((item) => item.id === "default")?.path ??
            this.defaultPath,
        ),
        "conversations",
      ),
    };
  }
  workspacePath(id: string, sessionId?: string): string | undefined {
    if (id !== "independent") return this.get(id).path;
    if (!sessionId) return undefined;
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        sessionId,
      )
    )
      throw new Error("Invalid independent conversation ID");
    return join(this.independent.path, sessionId);
  }
  async ensureWorkspace(id: string, sessionId: string): Promise<string> {
    const path = this.workspacePath(id, sessionId)!;
    // Imported projects already have a canonical path. Remote availability is
    // checked by file/process operations, never by conversation creation or send.
    return id === "independent" ? this.directories.ensure(path) : path;
  }
  private state: ProjectCatalogState = { activeId: "default", items: [] };
  private queue = Promise.resolve();
  private initializing: Promise<void> | undefined;
  private initialized = false;
  constructor(
    private readonly repository: ProjectRepository,
    private readonly defaultPath: string,
    private readonly directories: WorkspaceDirectoryPort,
  ) {}

  async initialize(): Promise<void> {
    if (this.initialized) return;
    this.initializing ??= this.initializeCatalog()
      .then(() => {
        this.initialized = true;
      })
      .finally(() => {
        this.initializing = undefined;
      });
    return this.initializing;
  }

  private async initializeCatalog(): Promise<void> {
    const workspacePath = await this.directories.ensure(this.defaultPath);
    const initial: ProjectCatalogState = {
      activeId: "default",
      items: [
        {
          id: "default",
          name: "Default",
          path: workspacePath,
          source: "builtin",
        },
      ],
    };
    const loaded = await this.repository.load(initial);
    this.state = {
      ...loaded,
      pendingPluginCleanupIds: Array.isArray(loaded.pendingPluginCleanupIds)
        ? loaded.pendingPluginCleanupIds.filter(
            (id): id is string =>
              typeof id === "string" && id.length > 0 && id.length <= 80,
          )
        : [],
    };
    await this.repository.save(this.state);
  }

  snapshot(): ProjectSnapshot {
    return structuredClone({
      activeId: this.state.activeId,
      items: this.state.items,
    });
  }
  pendingPluginCleanupIds(): readonly string[] {
    return [...(this.state.pendingPluginCleanupIds ?? [])];
  }
  get(id: string): Project {
    if (id === "independent") return this.independent;
    const project = this.state.items.find((item) => item.id === id);
    if (!project)
      throw new HostError("NOT_FOUND", "project-catalog", "项目不存在", false);
    return { ...project };
  }

  async importDirectory(
    path: string,
    displayName?: string,
    signal?: AbortSignal,
  ): Promise<void> {
    signal?.throwIfAborted();
    const resolved = await this.directories.resolve(path);
    await this.update((state) => {
      const existing = state.items.find((item) =>
        this.directories.samePath(item.path, resolved),
      );
      if (existing) return { ...state, activeId: existing.id };
      const project: Project = {
        id: randomUUID(),
        name: displayName
          ? this.name(displayName)
          : this.directories.basename(resolved) || resolved,
        path: resolved,
        source: resolved.startsWith("ssh://") ? "ssh" : "local",
      };
      return { activeId: project.id, items: [...state.items, project] };
    }, signal);
  }

  async createDirectory(
    parent: string,
    name: string,
    signal?: AbortSignal,
  ): Promise<void> {
    signal?.throwIfAborted();
    const segment = this.name(name);
    if (
      /[<>:"/\\|?*\u0000-\u001f]/.test(segment) ||
      /[. ]$/.test(segment) ||
      segment === "." ||
      segment === ".." ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(segment)
    )
      throw new Error("无效的文件夹名称");
    const path = await this.directories.create(parent, segment);
    await this.importDirectory(path, undefined, signal);
  }

  async assertLocalDirectory(id: string): Promise<void> {
    const project = this.get(id);
    if (project.source === "ssh") return;
    try {
      await this.directories.resolve(project.path);
    } catch (cause) {
      if (
        (cause as NodeJS.ErrnoException)?.code === "ENOENT" ||
        (cause as NodeJS.ErrnoException)?.code === "ENOTDIR"
      )
        throw new HostError(
          "NOT_FOUND",
          "project-directory",
          "项目文件夹不存在，可能已移动、改名或删除",
          true,
          cause,
        );
      throw cause;
    }
  }

  async relocate(
    id: string,
    path: string,
    signal?: AbortSignal,
  ): Promise<void> {
    signal?.throwIfAborted();
    const project = this.get(id);
    if (project.source !== "local")
      throw new HostError(
        "INVALID_STATE",
        "project-directory",
        "只能重新选择本地项目的文件夹",
        false,
      );
    const resolved = await this.directories.resolve(path);
    if (resolved.startsWith("ssh://"))
      throw new HostError(
        "INVALID_STATE",
        "project-directory",
        "请选择本地文件夹",
        false,
      );
    await this.update((state) => {
      this.get(id);
      if (
        state.items.some(
          (item) =>
            item.id !== id && this.directories.samePath(item.path, resolved),
        )
      )
        throw new HostError(
          "CONFLICT",
          "project-directory",
          "此文件夹已经属于另一个项目，请选择其他文件夹",
          false,
        );
      return {
        ...state,
        items: state.items.map((item) =>
          item.id === id ? { ...item, path: resolved } : item,
        ),
      };
    }, signal);
  }

  select(id: string, signal?: AbortSignal): Promise<void> {
    return this.update((state) => {
      this.get(id);
      return { ...state, activeId: id };
    }, signal);
  }
  rename(id: string, name: string, signal?: AbortSignal): Promise<void> {
    if (id === "independent")
      throw new Error("Independent conversation scope cannot be renamed");
    const title = this.name(name);
    return this.update((state) => {
      this.get(id);
      return {
        ...state,
        items: state.items.map((item) =>
          item.id === id ? { ...item, name: title } : item,
        ),
      };
    }, signal);
  }
  remove(id: string): Promise<void> {
    return this.removeProject(id, false);
  }
  removeForPluginCleanup(id: string): Promise<void> {
    return this.removeProject(id, true);
  }
  markPluginCleanupDone(id: string): Promise<void> {
    return this.update((state) => ({
      ...state,
      pendingPluginCleanupIds: (state.pendingPluginCleanupIds ?? []).filter(
        (item) => item !== id,
      ),
    }));
  }
  private removeProject(id: string, queueCleanup: boolean): Promise<void> {
    return this.update((state) => {
      if (this.get(id).source === "builtin")
        throw new HostError(
          "INVALID_STATE",
          "project-catalog",
          "默认项目不能移除",
          false,
        );
      return {
        ...state,
        activeId: state.activeId === id ? "default" : state.activeId,
        items: state.items.filter((item) => item.id !== id),
        ...(queueCleanup
          ? {
              pendingPluginCleanupIds: [
                ...new Set([...(state.pendingPluginCleanupIds ?? []), id]),
              ],
            }
          : {}),
      };
    });
  }
  private name(value: string): string {
    const name = value.trim();
    if (!name || name.length > 80)
      throw new HostError(
        "INVALID_STATE",
        "project-catalog",
        "项目名称应为 1–80 个字符",
        false,
      );
    return name;
  }
  private update(
    change: (state: ProjectCatalogState) => ProjectCatalogState,
    signal?: AbortSignal,
  ): Promise<void> {
    const result = this.queue.then(async () => {
      signal?.throwIfAborted();
      const previous = this.snapshot();
      const next = change(this.state);
      await this.repository.save(next);
      this.state = next;
      if (JSON.stringify(previous) !== JSON.stringify(this.snapshot())) {
        ++this.revision;
        for (const listener of this.listeners) {
          try {
            listener(this.versionedSnapshot());
          } catch (error) {
            console.warn("Project change observer failed", error);
          }
        }
      }
    });
    this.queue = result.catch(() => {});
    return result;
  }
}
