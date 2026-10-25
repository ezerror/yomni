import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { HookEvent } from "./store";

export interface HookRecord {
  at: string;
  event: HookEvent;
  name: string;
  projectId: string;
  outcome: "passed" | "warned" | "blocked" | "failed";
  exitCode: number | null;
  durationMs: number;
}

/** Bounded metadata only; event payloads and command output are not retained. */
export class HookHistory {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly file: string) {}

  private async load(): Promise<HookRecord[]> {
    try {
      const raw = await readFile(this.file, "utf8");
      if (raw.length > 100_000) throw new Error("钩子历史记录过大");
      const records = JSON.parse(raw) as HookRecord[];
      if (!Array.isArray(records) || records.length > 200)
        throw new Error("钩子历史记录格式无效");
      return records;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  async read(projectId?: string): Promise<HookRecord[]> {
    await this.queue;
    const records = await this.load();
    return (
      projectId
        ? records.filter((item) => item.projectId === projectId)
        : records
    )
      .slice(-30)
      .reverse();
  }

  append(record: HookRecord): Promise<void> {
    const work = this.queue.then(async () => {
      const records = (await this.load()).slice(-199);
      records.push(record);
      await mkdir(dirname(this.file), { recursive: true });
      const temp = `${this.file}.${randomUUID()}.tmp`;
      try {
        await writeFile(temp, JSON.stringify(records), "utf8");
        await rename(temp, this.file);
      } finally {
        await unlink(temp).catch(() => {});
      }
    });
    this.queue = work.catch(() => {});
    return work;
  }
}
