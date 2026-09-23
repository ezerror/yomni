import { randomUUID } from "node:crypto";
import { mkdir, realpath, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import type { Project, ProjectSnapshot } from "@modera/contracts";
import { readJson, writeJson } from "../infrastructure/atomic-json";

/** Owns the project catalog only. Removing a record never removes user files. */
export class ProjectService {
  private state: ProjectSnapshot = { activeId: "default", items: [] };
  private queue = Promise.resolve();
  constructor(
    private readonly file: string,
    private readonly defaultPath: string,
  ) {}

  async initialize(): Promise<void> {
    await mkdir(this.defaultPath, { recursive: true });
    const initial: ProjectSnapshot = {
      activeId: "default",
      items: [
        {
          id: "default",
          name: "Default",
          path: await realpath(this.defaultPath),
          source: "builtin",
        },
      ],
    };
    this.state = await readJson(this.file, initial);
    await writeJson(this.file, this.state);
  }

  snapshot(): ProjectSnapshot {
    return structuredClone(this.state);
  }
  get(id: string): Project {
    const project = this.state.items.find((item) => item.id === id);
    if (!project) throw new Error("项目不存在");
    return { ...project };
  }

  async importDirectory(path: string): Promise<void> {
    const resolved = await realpath(path);
    if (!(await stat(resolved)).isDirectory()) throw new Error("请选择文件夹");
    await this.update((state) => {
      const key = (value: string) =>
        process.platform === "win32" ? value.toLowerCase() : value;
      const existing = state.items.find(
        (item) => key(item.path) === key(resolved),
      );
      if (existing) return { ...state, activeId: existing.id };
      const project: Project = {
        id: randomUUID(),
        name: basename(resolved) || resolved,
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
    const path = join(await realpath(parent), segment);
    await mkdir(path); // Exclusive: never reuse or overwrite an existing directory.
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
        throw new Error("默认项目不能移除");
      return {
        activeId: state.activeId === id ? "default" : state.activeId,
        items: state.items.filter((item) => item.id !== id),
      };
    });
  }
  private name(value: string): string {
    const name = value.trim();
    if (!name || name.length > 80) throw new Error("项目名称应为 1–80 个字符");
    return name;
  }
  private update(
    change: (state: ProjectSnapshot) => ProjectSnapshot,
  ): Promise<void> {
    const result = this.queue.then(async () => {
      const next = change(this.state);
      await writeJson(this.file, next);
      this.state = next;
    });
    this.queue = result.catch(() => {});
    return result;
  }
}
