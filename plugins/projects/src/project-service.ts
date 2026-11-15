import { randomUUID } from "node:crypto";
import { basename } from "@yomni/plugin-sdk/workspace-path";
import type { WorkspaceResourceClient } from "@yomni/plugin-sdk/workspace-resources";
import type { WorkspaceResource } from "@yomni/contracts/workspace-resources";
import type {
  Project,
  ProjectSnapshot,
  ProjectCatalogEvent,
} from "@yomni/contracts";
import { ProjectError } from "./project-error";
import type { ProjectAppearance, ProjectDetailsPatch } from "@yomni/contracts";

export interface ProjectRepository {
  load(): Promise<ProjectCatalogState | undefined>;
  save(snapshot: ProjectCatalogState): Promise<void>;
}

/** Private persisted metadata; never exposed in the renderer's project snapshot. */
export interface ProjectCatalogState extends ProjectSnapshot {
  readonly items: readonly ProjectRecord[];
  readonly pendingPluginCleanupIds?: readonly string[];
}
export interface ProjectRecord extends Project {
  readonly resourceId: string;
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
  private state: ProjectCatalogState = { activeId: "", items: [] };
  private queue = Promise.resolve();
  private initializing: Promise<void> | undefined;
  private initialized = false;
  private closed = false;
  constructor(
    private readonly repository: ProjectRepository,
    private readonly workspaces: Pick<
      WorkspaceResourceClient,
      "register" | "create" | "resolve"
    >,
  ) {}

  async initialize(): Promise<void> {
    if (this.closed) throw new Error("Project catalog is closed");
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
    const loaded = await this.repository.load();
    if (loaded) {
      // Catalog reads and activation never probe or reallocate saved resources.
      this.state = loaded;
      return;
    }
    const initial: ProjectCatalogState = {
      activeId: "",
      items: [],
    };
    await this.repository.save(initial);
    this.state = initial;
  }

  snapshot(): ProjectSnapshot {
    return structuredClone({
      activeId: this.state.activeId,
      items: this.state.items,
    });
  }
  /** A graph drain barrier must not close a writer used by other finalizers. */
  async flush(): Promise<void> {
    await this.initializing;
    await this.queue;
  }
  /** New requests stop before the already accepted persistence queue is drained. */
  async close(): Promise<void> {
    this.closed = true;
    await this.flush();
    this.listeners.clear();
  }
  pendingPluginCleanupIds(): readonly string[] {
    return [...(this.state.pendingPluginCleanupIds ?? [])];
  }
  get(id: string): ProjectRecord {
    const project = this.state.items.find((item) => item.id === id);
    if (!project)
      throw new ProjectError(
        "NOT_FOUND",
        "project-catalog",
        "项目不存在",
        false,
      );
    return structuredClone(project);
  }

  async importDirectory(
    path: string,
    displayName?: string,
    signal?: AbortSignal,
    appearance?: ProjectAppearance,
  ): Promise<void> {
    this.assertOpen(signal);
    const resource = await this.workspaces.register({ path }, { signal });
    await this.importResource(resource, displayName, signal, appearance);
  }

  private importResource(
    resource: WorkspaceResource,
    displayName?: string,
    signal?: AbortSignal,
    appearance?: ProjectAppearance,
  ): Promise<void> {
    return this.update((state) => {
      const existing = state.items.find(
        (item) => item.resourceId === resource.id,
      );
      if (existing) return { ...state, activeId: existing.id };
      const project: ProjectRecord = {
        id: randomUUID(),
        name: displayName
          ? this.name(displayName)
          : basename(resource.path) || resource.path,
        path: resource.path,
        resourceId: resource.id,
        source: resource.path.startsWith("ssh://") ? "ssh" : "local",
        ...(appearance ? { appearance: { ...appearance } } : {}),
      };
      return {
        ...state,
        activeId: project.id,
        items: [...state.items, project],
      };
    }, signal);
  }

  async createDirectory(
    parent: string,
    name: string,
    signal?: AbortSignal,
    appearance?: ProjectAppearance,
  ): Promise<void> {
    this.assertOpen(signal);
    const segment = this.name(name);
    const resource = await this.workspaces.create(
      { parent, name: segment },
      { signal },
    );
    await this.importResource(resource, undefined, signal, appearance);
  }

  async assertLocalDirectory(id: string): Promise<void> {
    const project = this.get(id);
    if (project.source === "ssh") return;
    try {
      await this.workspaces.resolve(project.resourceId);
    } catch (cause) {
      if (
        (cause as NodeJS.ErrnoException)?.code === "ENOENT" ||
        (cause as NodeJS.ErrnoException)?.code === "ENOTDIR"
      )
        throw new ProjectError(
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
    this.assertOpen(signal);
    const project = this.get(id);
    if (project.source !== "local")
      throw new ProjectError(
        "INVALID_STATE",
        "project-directory",
        "只能重新选择本地项目的文件夹",
        false,
      );
    if (path.startsWith("ssh://"))
      throw new ProjectError(
        "INVALID_STATE",
        "project-directory",
        "请选择本地文件夹",
        false,
      );
    const resource = await this.workspaces.register({ path }, { signal });
    await this.update((state) => {
      this.get(id);
      if (
        state.items.some(
          (item) => item.id !== id && item.resourceId === resource.id,
        )
      )
        throw new ProjectError(
          "CONFLICT",
          "project-directory",
          "此文件夹已经属于另一个项目，请选择其他文件夹",
          false,
        );
      return {
        ...state,
        items: state.items.map((item) =>
          item.id === id
            ? { ...item, path: resource.path, resourceId: resource.id }
            : item,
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
  updateDetails(
    id: string,
    patch: ProjectDetailsPatch,
    signal?: AbortSignal,
  ): Promise<void> {
    const name = patch.name === undefined ? undefined : this.name(patch.name);
    return this.update((state) => {
      this.get(id);
      return {
        ...state,
        items: state.items.map((item) =>
          item.id === id
            ? {
                ...item,
                ...(name === undefined ? {} : { name }),
                ...(patch.appearance
                  ? { appearance: { ...patch.appearance } }
                  : {}),
              }
            : item,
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
      this.get(id);
      const items = state.items.filter((item) => item.id !== id);
      return {
        ...state,
        activeId: state.activeId === id ? (items[0]?.id ?? "") : state.activeId,
        items,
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
      throw new ProjectError(
        "INVALID_STATE",
        "project-catalog",
        "项目名称应为 1–80 个字符",
        false,
      );
    return name;
  }
  private assertOpen(signal?: AbortSignal): void {
    if (this.closed) throw new Error("Project catalog is closed");
    signal?.throwIfAborted();
  }
  private update(
    change: (state: ProjectCatalogState) => ProjectCatalogState,
    signal?: AbortSignal,
  ): Promise<void> {
    if (this.closed)
      return Promise.reject(new Error("Project catalog is closed"));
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
