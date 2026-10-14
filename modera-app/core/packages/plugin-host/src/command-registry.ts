import type {
  PluginCommandContribution,
  PluginCommandDescriptor,
  ToolContext,
  PluginUiRequest,
  PluginPermission,
} from "@modera/contracts";
import Ajv, { type ValidateFunction } from "ajv";
import { cancellable } from "./lifecycle";
import { z } from "zod";

/** Activation-owned commands; disabling a plugin disposes its entries. */
export class CommandRegistry {
  private readonly validator = new Ajv({ strict: false, allErrors: true });
  private readonly schemas = new WeakMap<
    PluginCommandContribution,
    ValidateFunction
  >();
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
    if (owner === "host" || owner.startsWith("host."))
      throw new Error("Host command namespace is reserved");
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
      if (command.surfaceOnly) {
        if (
          typeof command.run !== "function" ||
          !command.inputSchema ||
          !Array.isArray(command.requiredPermissions)
        )
          throw new Error(
            "Callable commands require run, schema and permissions",
          );
        this.schemas.set(command, this.validator.compile(command.inputSchema));
      } else if (command.run)
        throw new Error("Callable command requires surfaceOnly");
    }
    for (const command of commands)
      this.entries.set(command.id, { owner, command, signal });
    return () => {
      for (const command of commands)
        if (this.entries.get(command.id)?.command === command)
          this.entries.delete(command.id);
    };
  }

  list(projectId: string): PluginCommandDescriptor[] {
    return [...this.entries.values()]
      .filter(
        (entry) =>
          !entry.command.surfaceOnly &&
          !entry.signal.aborted &&
          this.available(entry.owner, projectId),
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
      entry.command.surfaceOnly ||
      entry.signal.aborted ||
      !this.available(entry.owner, projectId)
    )
      throw new Error("Command unavailable");
    await entry.command.execute({ projectId, sessionId, signal: entry.signal });
  }

  /** Only the host may supply scope/owner, after surface admission and permission checks. */
  async executeBound(
    owner: string,
    id: string,
    input: unknown,
    context: ToolContext,
    request: PluginUiRequest,
    allowed: readonly string[],
    depth = 0,
    permissionBudget?: readonly PluginPermission[],
  ): Promise<unknown> {
    const entry = this.entries.get(id);
    if (
      !allowed.includes(id) ||
      !entry ||
      entry.owner !== owner ||
      !entry.command.surfaceOnly ||
      !entry.command.run ||
      entry.signal.aborted ||
      !this.available(owner, context.projectId ?? "")
    )
      throw new Error("Command unavailable");
    if (depth >= 16) throw new Error("Command nesting limit exceeded");
    const budget = permissionBudget ?? entry.command.requiredPermissions ?? [];
    if (
      !(entry.command.requiredPermissions ?? []).every((permission) =>
        budget.includes(permission),
      )
    )
      throw new Error("Nested command exceeds caller permissions");
    const signal = AbortSignal.any([context.signal, entry.signal]);
    signal.throwIfAborted();
    const selected = structuredClone(input);
    if (!this.schemas.get(entry.command)?.(selected))
      throw new Error("Invalid command input");
    const frozen = Object.freeze({ ...context, signal });
    const result = await cancellable(
      Promise.resolve(
        entry.command.run(selected, {
          context: frozen,
          request: structuredClone(request),
          commands: {
            execute: (nextId, nextInput) =>
              this.executeBound(
                owner,
                nextId,
                nextInput,
                frozen,
                request,
                [nextId],
                depth + 1,
                budget,
              ),
          },
        }),
      ),
      signal,
    );
    signal.throwIfAborted();
    if (
      this.entries.get(id) !== entry ||
      !this.available(owner, context.projectId ?? "")
    )
      throw new Error("Command disabled");
    return structuredClone(result ?? null);
  }

  bound(owner: string, id: string): PluginCommandContribution {
    const entry = this.entries.get(id);
    if (!entry || entry.owner !== owner || !entry.command.surfaceOnly)
      throw new Error("Unknown surface command: " + id);
    return entry.command;
  }
}
