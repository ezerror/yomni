import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { ActionError } from "./git";

export interface ProjectScript {
  id: string;
  name: string;
  command: string;
  icon?: string;
}
export class ScriptStore {
  private queues = new Map<string, Promise<unknown>>();
  constructor(private readonly directory: string) {}
  private path(project: string) {
    return join(
      this.directory,
      `${createHash("sha256").update(project).digest("hex")}.json`,
    );
  }
  async read(project: string): Promise<ProjectScript[]> {
    try {
      const value: unknown = JSON.parse(
        await readFile(this.path(project), "utf8"),
      );
      if (
        !Array.isArray(value) ||
        value.some(
          (item) =>
            !item ||
            typeof item.id !== "string" ||
            typeof item.name !== "string" ||
            typeof item.command !== "string",
        )
      )
        throw new Error("Invalid scripts file");
      return value;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw new ActionError("脚本配置无法读取，请检查插件数据目录后重试。");
    }
  }
  update(
    project: string,
    edit: {
      id?: string;
      name?: string;
      command?: string;
      icon?: string;
      remove?: boolean;
    },
  ) {
    const previous = this.queues.get(project) ?? Promise.resolve();
    const pending = previous
      .catch(() => undefined)
      .then(async () => {
        const scripts = await this.read(project);
        const index = edit.id
          ? scripts.findIndex((item) => item.id === edit.id)
          : -1;
        if (edit.id && index < 0)
          throw new ActionError("脚本已被移除，请刷新后重试。");
        if (edit.remove) {
          if (index < 0) throw new ActionError("请选择要移除的脚本。");
          scripts.splice(index, 1);
        } else {
          const name = edit.name?.trim(),
            command = edit.command?.trim();
          if (!name || name.length > 80 || !command || command.length > 8000)
            throw new ActionError(
              "请填写脚本名称（最多 80 字）和命令（最多 8000 字）。",
            );
          const icon =
            edit.icon ?? (index < 0 ? "play" : scripts[index]?.icon) ?? "play";
          if (
            !["play", "test", "lint", "configure", "build", "debug"].includes(
              icon,
            )
          )
            throw new ActionError("请选择有效脚本图标。");
          const script = { id: edit.id ?? randomUUID(), name, command, icon };
          if (index < 0) scripts.push(script);
          else scripts[index] = script;
        }
        await mkdir(this.directory, { recursive: true });
        const temporary = `${this.path(project)}.${randomUUID()}.tmp`;
        await writeFile(temporary, JSON.stringify(scripts, null, 2), "utf8");
        await rename(temporary, this.path(project));
      });
    this.queues.set(project, pending);
    void pending
      .finally(() => {
        if (this.queues.get(project) === pending) this.queues.delete(project);
      })
      .catch(() => undefined);
    return pending;
  }
}
