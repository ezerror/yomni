import { randomUUID } from "node:crypto";
import type { Project, ProjectSnapshot } from "@modera/contracts";
import { HostError } from "../infrastructure/host-error";

export interface ProjectRepository {
  load(initial: ProjectSnapshot): Promise<ProjectSnapshot>;
  save(snapshot: ProjectSnapshot): Promise<void>;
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
  private state: ProjectSnapshot = { activeId: "default", items: [] };
  private queue = Promise.resolve();
  constructor(
    private readonly repository: ProjectRepository,
    private readonly defaultPath: string,
    private readonly directories: WorkspaceDirectoryPort,
  ) {}

  async initialize(): Promise<void> {
    const workspacePath = await this.directories.ensure(this.defaultPath);
    const initial: ProjectSnapshot = {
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
    this.state = await this.repository.load(initial);
    await this.repository.save(this.state);
  }

  snapshot(): ProjectSnapshot {
    return structuredClone(this.state);
  }
  get(id: string): Project {
    const project = this.state.items.find((item) => item.id === id);
    if (!project)
      throw new HostError("NOT_FOUND", "project-catalog", "项目不存在", false);
    return { ...project };
  }

  async importDirectory(path: string): Promise<void> {
    const resolved = await this.directories.resolve(path);
    await this.update((state) => {
      const existing = state.items.find((item) =>
        this.directories.samePath(item.path, resolved),
      );
      if (existing) return { ...state, activeId: existing.id };
      const project: Project = {
        id: randomUUID(),
        name: this.directories.basename(resolved) || resolved,
        path: resolved,
        source: "local",
      };
      return { activeId: project.id, items: [...state.items, project] };
    });
  }

  async createDirectory(parent: string, name: string): Promise<void> {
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
    await this.importDirectory(path);
  }

  select(id: string): Promise<void> {
    return this.update((state) => {
      this.get(id);
      return { ...state, activeId: id };
    });
  }
  rename(id: string, name: string): Promise<void> {
    const title = this.name(name);
    return this.update((state) => {
      this.get(id);
      return {
        ...state,
        items: state.items.map((item) =>
          item.id === id ? { ...item, name: title } : item,
        ),
      };
    });
  }
  remove(id: string): Promise<void> {
    return this.update((state) => {
      if (this.get(id).source === "builtin")
        throw new HostError(
          "INVALID_STATE",
          "project-catalog",
          "默认项目不能移除",
          false,
        );
      return {
        activeId: state.activeId === id ? "default" : state.activeId,
        items: state.items.filter((item) => item.id !== id),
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
    change: (state: ProjectSnapshot) => ProjectSnapshot,
  ): Promise<void> {
    const result = this.queue.then(async () => {
      const next = change(this.state);
      await this.repository.save(next);
      this.state = next;
    });
    this.queue = result.catch(() => {});
    return result;
  }
}
