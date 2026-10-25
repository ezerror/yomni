import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export const EVENTS = [
  "beforePrompt",
  "beforeTool",
  "afterTool",
  "sessionCreated",
  "runFinished",
] as const;
export type HookEvent = (typeof EVENTS)[number];
export interface HookRule {
  id: string;
  name: string;
  event: HookEvent;
  command: string;
  enabled: boolean;
  timeoutMs: number;
  toolPattern?: string;
}
interface Data {
  version: 1;
  revision: number;
  scopes: Record<string, HookRule[]>;
}
const key = (projectId?: string) =>
  projectId ? `project:${projectId}` : "global";

export function validateRules(value: unknown): HookRule[] {
  if (!Array.isArray(value) || value.length > 64)
    throw new Error("钩子规则最多 64 条");
  const ids = new Set<string>();
  return value.map((raw: unknown) => {
    const item = raw as Partial<HookRule> | null;
    if (
      !item ||
      typeof item !== "object" ||
      typeof item.id !== "string" ||
      !/^[\w.-]{1,80}$/.test(item.id) ||
      ids.has(item.id) ||
      typeof item.name !== "string" ||
      !item.name.trim() ||
      item.name.length > 120 ||
      !EVENTS.includes(item.event as HookEvent) ||
      typeof item.command !== "string" ||
      !item.command.trim() ||
      item.command.length > 8192 ||
      typeof item.enabled !== "boolean" ||
      !Number.isSafeInteger(item.timeoutMs) ||
      item.timeoutMs! < 100 ||
      item.timeoutMs! > 30000 ||
      (item.toolPattern !== undefined &&
        (typeof item.toolPattern !== "string" ||
          !/^[\w.*-]{1,128}$/.test(item.toolPattern))) ||
      (item.toolPattern !== undefined &&
        item.event !== "beforeTool" &&
        item.event !== "afterTool")
    )
      throw new Error("钩子规则格式无效");
    ids.add(item.id);
    return {
      id: item.id,
      name: item.name.trim(),
      event: item.event,
      command: item.command,
      enabled: item.enabled,
      timeoutMs: item.timeoutMs,
      ...(item.toolPattern ? { toolPattern: item.toolPattern } : {}),
    } as HookRule;
  });
}

/** A single revision and queue prevent concurrent settings windows losing writes. */
export class HookStore {
  private queue: Promise<unknown> = Promise.resolve();
  private cached?: Data;
  constructor(private readonly file: string) {}

  private async load(): Promise<Data> {
    if (this.cached) return this.cached;
    let raw: string;
    try {
      raw = await readFile(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        this.cached = { version: 1, revision: 0, scopes: {} };
        return this.cached;
      }
      throw error;
    }
    if (raw.length > 2_000_000) throw new Error("钩子配置过大");
    const data = JSON.parse(raw) as Data;
    if (
      data.version !== 1 ||
      !Number.isSafeInteger(data.revision) ||
      data.revision < 0 ||
      !data.scopes ||
      typeof data.scopes !== "object" ||
      Array.isArray(data.scopes) ||
      Object.keys(data.scopes).length > 256
    )
      throw new Error("钩子配置格式无效");
    for (const [scope, rules] of Object.entries(data.scopes)) {
      if (scope !== "global" && !scope.startsWith("project:"))
        throw new Error("钩子配置范围无效");
      data.scopes[scope] = validateRules(rules);
    }
    this.cached = data;
    return data;
  }

  async read(projectId?: string) {
    await this.queue;
    const data = await this.load();
    return {
      revision: data.revision,
      rules: [...(data.scopes[key(projectId)] ?? [])],
      inherited: projectId ? [...(data.scopes.global ?? [])] : [],
    };
  }

  async effective(projectId: string): Promise<HookRule[]> {
    const { inherited, rules } = await this.read(projectId);
    return [...inherited, ...rules].filter((rule) => rule.enabled);
  }

  save(
    revision: number,
    value: unknown,
    signal: AbortSignal,
    projectId?: string,
  ): Promise<void> {
    const rules = validateRules(value);
    const work = this.queue.then(async () => {
      signal.throwIfAborted();
      const data = structuredClone(await this.load());
      if (data.revision !== revision)
        throw new Error("钩子规则已在其他窗口修改，请重新加载");
      if (rules.length) data.scopes[key(projectId)] = rules;
      else delete data.scopes[key(projectId)];
      if (Object.keys(data.scopes).length > 256)
        throw new Error("钩子项目数量过多");
      data.revision++;
      await mkdir(dirname(this.file), { recursive: true });
      const temp = `${this.file}.${randomUUID()}.tmp`;
      try {
        await writeFile(temp, JSON.stringify(data), "utf8");
        signal.throwIfAborted();
        await rename(temp, this.file);
        this.cached = data;
      } finally {
        await unlink(temp).catch(() => {});
      }
    });
    this.queue = work.catch(() => {});
    return work;
  }
}
