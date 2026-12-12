import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { readFile as readWorkspaceFile } from "@yomni/plugin-sdk/workspace-fs";
import { ActionError } from "./git";

export interface ProjectScript {
  id: string;
  name: string;
  command: string;
  icon?: string;
  source?: "repository";
  previewUrl?: string;
  runOnWorktreeCreate?: boolean;
}

/** Repository actions are read from the active checkout, including on a worktree. */
export async function repositoryScripts(
  root: string,
  locale = "en",
): Promise<ProjectScript[]> {
  let text: string;
  try {
    text = await readWorkspaceFile(
      join(root, ".yomni", "actions.json"),
      "utf8",
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const invalid = () =>
    new ActionError(
      locale.startsWith("zh")
        ? "请检查 .yomni/actions.json 中的脚本配置，然后刷新。"
        : "Check the scripts in .yomni/actions.json and refresh.",
    );
  let config: { scripts?: unknown } | null;
  try {
    config = JSON.parse(text);
  } catch {
    throw invalid();
  }
  if (!Array.isArray(config?.scripts) || config.scripts.length > 50)
    throw invalid();
  const names = new Set<string>();
  return config.scripts.map((value: Partial<ProjectScript> | null) => {
    if (typeof value?.name !== "string" || typeof value.command !== "string")
      throw invalid();
    const name = value.name.trim(),
      command = value.command.trim();
    if (
      !name ||
      !command ||
      name.length > 80 ||
      command.length > 8000 ||
      names.has(name)
    )
      throw invalid();
    names.add(name);
    if (
      value.icon !== undefined &&
      !["play", "test", "lint", "configure", "build", "debug"].includes(
        value.icon,
      )
    )
      throw invalid();
    if (
      value.runOnWorktreeCreate !== undefined &&
      typeof value.runOnWorktreeCreate !== "boolean"
    )
      throw invalid();
    if (
      value.previewUrl !== undefined &&
      (typeof value.previewUrl !== "string" ||
        !URL.canParse(value.previewUrl) ||
        !["http:", "https:"].includes(new URL(value.previewUrl).protocol))
    )
      throw invalid();
    const digest = createHash("sha256")
      .update(
        JSON.stringify([
          name,
          command,
          value.previewUrl,
          value.runOnWorktreeCreate,
        ]),
      )
      .digest("hex");
    return {
      id: `repo-${digest}`,
      name,
      command,
      source: "repository",
      ...(value.icon && { icon: value.icon }),
      ...(value.previewUrl && { previewUrl: value.previewUrl }),
      ...(value.runOnWorktreeCreate && { runOnWorktreeCreate: true }),
    };
  });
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
  async list(
    project: string,
    root: string,
    locale?: string,
  ): Promise<ProjectScript[]> {
    const [personal, shared] = await Promise.all([
      this.read(project),
      repositoryScripts(root, locale),
    ]);
    return [...personal, ...shared];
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
