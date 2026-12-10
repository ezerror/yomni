import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  validQuickCommand,
  type QuickCommand,
  type QuickCommandChange,
  type QuickCommandList,
} from "../shared/quick-commands";

type StoredCommand = Omit<QuickCommand, "projectOnly"> & { projectId?: string };

export class TerminalQuickCommands {
  private readonly path: string;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly storagePath: string) {
    this.path = join(storagePath, "quick-commands.json");
  }

  private async read(): Promise<StoredCommand[]> {
    try {
      const data: unknown = JSON.parse(await readFile(this.path, "utf8"));
      if (!Array.isArray(data) || !data.every((item) =>
        item && typeof item.id === "string" &&
        Number.isSafeInteger(item.revision) && item.revision > 0 &&
        typeof item.appendEnter === "boolean" &&
        (item.projectId === undefined || typeof item.projectId === "string") &&
        validQuickCommand(item),
      )) throw new Error("Invalid terminal quick command storage");
      return data;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  private visible(items: StoredCommand[], projectId?: string): QuickCommandList {
    return {
      projectScoped: !!projectId,
      commands: items
        .filter((item) => !item.projectId || item.projectId === projectId)
        .map(({ projectId: owner, ...item }) => ({ ...item, projectOnly: !!owner })),
    };
  }

  async list(projectId: string | undefined, signal: AbortSignal) {
    await this.tail;
    signal.throwIfAborted();
    const commands = await this.read();
    signal.throwIfAborted();
    return this.visible(commands, projectId);
  }

  change(input: QuickCommandChange, projectId: string | undefined, signal: AbortSignal) {
    const result = this.tail.then(async () => {
      signal.throwIfAborted();
      const commands = await this.read();
      const index = commands.findIndex((item) => item.id === input.id);
      const existing = commands[index];
      if (existing?.projectId && existing.projectId !== projectId)
        throw new Error("Quick command unavailable");
      if ((existing?.revision ?? 0) !== input.revision)
        throw new Error("Quick command changed");
      if (input.action === "delete") {
        if (!existing) throw new Error("Quick command unavailable");
        commands.splice(index, 1);
      } else {
        if (typeof input.appendEnter !== "boolean" || typeof input.projectOnly !== "boolean" ||
          !validQuickCommand(input) || (input.projectOnly && !projectId))
          throw new Error("Invalid quick command");
        const next = {
          id: input.id,
          revision: input.revision + 1,
          label: input.label.trim(),
          command: input.command.trimEnd(),
          appendEnter: input.appendEnter,
          ...(input.projectOnly ? { projectId } : {}),
        };
        if (existing) commands[index] = next;
        else commands.push(next);
      }
      await mkdir(this.storagePath, { recursive: true });
      const temporary = `${this.path}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, JSON.stringify(commands), "utf8");
        signal.throwIfAborted();
        await rename(temporary, this.path);
      } finally {
        await rm(temporary, { force: true });
      }
      return this.visible(commands, projectId);
    });
    this.tail = result.catch(() => {});
    return result;
  }
}
