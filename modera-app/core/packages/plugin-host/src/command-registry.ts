import type {
  PluginCommandContribution,
  PluginCommandDescriptor,
} from "@modera/contracts";
import { z } from "zod";

/** Activation-owned commands; disabling a plugin disposes its entries. */
export class CommandRegistry {
  private readonly entries = new Map<
    string,
    { owner: string; command: PluginCommandContribution; signal: AbortSignal }
  >();

  constructor(
    private readonly available: (owner: string, projectId: string) => boolean,
  ) {}

  register(
    owner: string,
    commands: readonly PluginCommandContribution[],
    signal: AbortSignal,
  ): () => void {
    if (commands.length > 30) throw new Error("Too many plugin commands");
    const ids = new Set<string>();
    for (const command of commands) {
      if (command.accountMenu)
        z.object({
          title: z.string().min(1).max(120),
          locales: z
            .record(
              z.object({ title: z.string().max(120).optional() }).strict(),
            )
            .optional(),
        })
          .strict()
          .parse(command.accountMenu);
      if (
        !command ||
        typeof command.id !== "string" ||
        !command.id.startsWith(owner + ".") ||
        command.id.length > 100 ||
        ids.has(command.id) ||
        this.entries.has(command.id) ||
        typeof command.title !== "string" ||
        !command.title.trim() ||
        command.title.length > 120 ||
        (command.category !== undefined &&
          (typeof command.category !== "string" ||
            command.category.length > 80)) ||
        (command.kind !== undefined &&
          !["action", "navigation", "help"].includes(command.kind)) ||
        !Array.isArray(command.keywords ?? []) ||
        (command.keywords ?? []).length > 12 ||
        (command.keywords ?? []).some(
          (word) => typeof word !== "string" || word.length > 60,
        ) ||
        typeof command.execute !== "function"
      )
        throw new Error("Invalid plugin command");
      ids.add(command.id);
    }
    for (const command of commands)
      this.entries.set(command.id, { owner, command, signal });
    return () => {
      for (const id of ids) this.entries.delete(id);
    };
  }

  list(projectId: string): PluginCommandDescriptor[] {
    return [...this.entries.values()]
      .filter(
        (entry) =>
          !entry.signal.aborted && this.available(entry.owner, projectId),
      )
      .map(({ owner, command }) => ({
        id: command.id,
        owner,
        title: command.title,
        ...(command.accountMenu
          ? { accountMenu: structuredClone(command.accountMenu) }
          : {}),
        keywords: command.keywords ?? [],
        ...(command.category ? { category: command.category } : {}),
        ...(command.kind ? { kind: command.kind } : {}),
      }));
  }

  async execute(
    id: string,
    projectId: string,
    sessionId: string,
  ): Promise<void> {
    const entry = this.entries.get(id);
    if (
      !entry ||
      entry.signal.aborted ||
      !this.available(entry.owner, projectId)
    )
      throw new Error("Command unavailable");
    await entry.command.execute({ projectId, sessionId, signal: entry.signal });
  }
}
