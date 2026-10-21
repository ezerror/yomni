import { isHostCommandNamespace } from "./host-namespace";
import type {
  PluginCommandContribution,
  PluginCommandDescriptor,
  ToolContext,
  PluginUiRequest,
  PluginPermission,
} from "@modera/contracts";
import Ajv, { type ValidateFunction } from "ajv";
import {
  CommandDispatcher,
  type CommandCall,
  type CommandEntry,
  type CommandAuthority,
  type ProviderCall,
} from "./command-dispatcher";
import { z } from "zod";

/** Copy declaration data without cloning or freezing plugin handler functions. */
function snapshotCommand(
  command: PluginCommandContribution,
): PluginCommandContribution {
  if (!command || typeof command !== "object")
    throw new Error("Invalid plugin command");
  const { run, execute, ...metadata } = command;
  const copy = structuredClone(metadata);
  const visited = new WeakSet<object>();
  const freeze = (value: unknown): void => {
    if (!value || typeof value !== "object" || visited.has(value)) return;
    visited.add(value);
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  };
  freeze(copy);
  return Object.freeze({
    ...copy,
    ...(run ? { run } : {}),
    ...(execute ? { execute } : {}),
  });
}

/** Activation-owned commands; disabling a plugin disposes its entries. */
export class CommandRegistry {
  private readonly validator = new Ajv({ strict: false, allErrors: true });
  private readonly entries = new Map<string, CommandEntry>();
  private readonly dispatcher: CommandDispatcher;
  private readonly approvedDelegations = new WeakMap<
    CommandCall,
    () => boolean
  >();
  private providerPolicy: (
    owner: string,
    command: string,
    provider: ProviderCall,
    context: ToolContext,
  ) => boolean = () => false;

  constructor(
    private readonly available: (owner: string, projectId: string) => boolean,
    grantedPermissions?: (owner: string) => readonly PluginPermission[],
    private readonly scopeSignal?: (
      owner: string,
      projectId: string,
    ) => AbortSignal,
    private readonly mayCall: (owner: string, id: string) => boolean = () =>
      true,
  ) {
    this.dispatcher = new CommandDispatcher(
      (id) => this.entries.get(id),
      available,
      grantedPermissions,
      scopeSignal,
      mayCall,
      (owner, command, provider, context) =>
        this.providerPolicy(owner, command, provider, context),
      (call) => {
        const active = this.approvedDelegations.get(call);
        if (active && !active()) throw new Error("Provider delegation expired");
        return !!active;
      },
    );
  }

  register(
    owner: string,
    commands: readonly PluginCommandContribution[],
    signal: AbortSignal,
    host = false,
    usable?: (context: ToolContext) => boolean,
  ): () => void {
    if (host !== isHostCommandNamespace(owner))
      throw new Error("Host command namespace is reserved");
    if (commands.length > 30) throw new Error("Too many plugin commands");
    const definitions = commands.map(snapshotCommand);
    const ids = new Set<string>();
    const schemas = new Map<PluginCommandContribution, ValidateFunction>();
    for (const command of definitions) {
      if (command?.accountMenu)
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
        (command.visibility !== undefined &&
          !["private", "public"].includes(command.visibility)) ||
        (typeof command.run !== "function" &&
          typeof command.execute !== "function")
      )
        throw new Error("Invalid plugin command");
      ids.add(command.id);
      if (command.run) {
        if (
          typeof command.run !== "function" ||
          !command.inputSchema ||
          !Array.isArray(command.requiredPermissions)
        )
          throw new Error(
            "Callable commands require run, schema and permissions",
          );
        schemas.set(command, this.validator.compile(command.inputSchema));
      }
    }
    const lifetime = new AbortController();
    const registrationSignal = AbortSignal.any([signal, lifetime.signal]);
    for (const command of definitions)
      this.entries.set(command.id, {
        owner,
        host,
        command,
        signal: registrationSignal,
        validate: schemas.get(command),
        ...(usable ? { usable } : {}),
      });
    return () => {
      lifetime.abort(new Error("Command registration disposed"));
      for (const command of definitions)
        if (this.entries.get(command.id)?.signal === registrationSignal)
          this.entries.delete(command.id);
    };
  }

  /** Existing UI adapter: callable commands require explicit account-menu placement. */
  list(projectId: string): PluginCommandDescriptor[] {
    return [...this.entries.values()]
      .filter(
        (entry) =>
          (!entry.command.run || !!entry.command.accountMenu) &&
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

  /** Existing UI entry point; callable account menu commands use the dispatcher. */
  async execute(
    id: string,
    projectId: string,
    sessionId: string,
  ): Promise<void> {
    const entry = this.entries.get(id);
    if (
      !entry ||
      (entry.command.run && !entry.command.accountMenu) ||
      entry.signal.aborted ||
      !this.available(entry.owner, projectId)
    )
      throw new Error("Command unavailable");
    if (entry.command.run) {
      await this.executeBound(
        entry.owner,
        id,
        {},
        {
          projectId,
          sessionId,
          runId: "user-interface",
          signal: entry.signal,
        },
        { id: "account-menu", projectId, sessionId, locale: "zh-CN" },
        [id],
      );
      return;
    }
    await entry.command.execute!({
      projectId,
      sessionId,
      signal: entry.signal,
    });
  }

  /** Trust comes from a live host registration, never a caller-supplied prefix. */
  isHostOwner(owner: string): boolean {
    return [...this.entries.values()].some(
      (entry) => entry.host && entry.owner === owner && !entry.signal.aborted,
    );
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
    authority?: CommandAuthority,
  ): Promise<unknown> {
    return this.dispatcher.execute({
      ...authority,
      caller: owner,
      id,
      input,
      context,
      request,
      allowed,
      depth,
      permissionBudget: permissionBudget ?? authority?.permissionBudget,
    });
  }

  useProviderPolicy(policy: typeof this.providerPolicy): void {
    this.providerPolicy = policy;
  }
  isProviderAvailable(
    owner: string,
    command: string,
    provider: ProviderCall,
    context: ToolContext,
    request: PluginUiRequest,
    hostCaller = false,
    permissionBudget?: readonly PluginPermission[],
  ): boolean {
    try {
      context.signal.throwIfAborted();
      this.dispatcher.admit(
        {
          ...this.dispatcher.authority(context),
          caller: owner,
          id: command,
          input: null,
          provider,
          hostCaller,
          permissionBudget:
            permissionBudget ??
            this.dispatcher.authority(context)?.permissionBudget,
          context,
          request,
          allowed: [command],
          depth: 0,
        },
        false,
      );
      return true;
    } catch {
      return false;
    }
  }
  executeProvider(
    owner: string,
    command: string,
    provider: ProviderCall,
    input: unknown,
    context: ToolContext,
    request: PluginUiRequest,
    hostCaller = false,
    signal = context.signal,
    permissionBudget?: readonly PluginPermission[],
  ): Promise<unknown> {
    const authority = this.dispatcher.authority(context);
    return this.dispatcher.execute({
      ...authority,
      caller: owner,
      id: command,
      provider,
      hostCaller,
      permissionBudget: permissionBudget ?? authority?.permissionBudget,
      input,
      context: { ...context, signal },
      request,
      allowed: [command],
      depth: authority?.callers?.length ?? 0,
    });
  }
  /** Candidate admission uses the provider's own grants, without granting the caller anything. */
  isDelegationAvailable(
    owner: string,
    command: string,
    provider: ProviderCall,
    context: ToolContext,
    request: PluginUiRequest,
    hostCaller = false,
  ): boolean {
    const entry = this.entries.get(command);
    if (!entry || !this.providerPolicy(owner, command, provider, context))
      return false;
    if (!hostCaller && !this.available(owner, context.projectId ?? ""))
      return false;
    if (this.dispatcher.authority(context)?.readOnly && !entry.command.readOnly)
      return false;
    if (entry.command.visibility !== "public") return false;
    try {
      this.dispatcher.admit(
        {
          caller: entry.owner,
          id: command,
          input: null,
          hostCaller: !!entry.host,
          context,
          request,
          allowed: [command],
          depth: 0,
          permissionBudget: entry.command.requiredPermissions ?? [],
        },
        false,
      );
      return true;
    } catch {
      return false;
    }
  }
  /** Only the provider registry can reach this host-side API after a bound approval. */
  async executeDelegatedProvider(
    owner: string,
    command: string,
    provider: ProviderCall,
    input: unknown,
    context: ToolContext,
    request: PluginUiRequest,
    hostCaller: boolean,
    signal: AbortSignal,
    active: () => boolean,
  ): Promise<unknown> {
    const authority = this.dispatcher.authority(context);
    const call: CommandCall = {
      ...authority,
      caller: owner,
      id: command,
      provider,
      hostCaller,
      permissionBudget:
        this.entries.get(command)?.command.requiredPermissions ?? [],
      input,
      context: { ...context, signal },
      request,
      allowed: [command],
      depth: authority?.callers?.length ?? 0,
    };
    this.approvedDelegations.set(call, active);
    try {
      return await this.dispatcher.execute(call);
    } finally {
      this.approvedDelegations.delete(call);
    }
  }
  /** Metadata-only admission; execution always checks again with real input. */
  isAvailable(
    owner: string,
    id: string,
    context: ToolContext,
    request: PluginUiRequest,
    allowed: readonly string[],
  ): boolean {
    try {
      context.signal.throwIfAborted();
      this.dispatcher.admit(
        { caller: owner, id, input: null, context, request, allowed, depth: 0 },
        false,
      );
      return true;
    } catch {
      return false;
    }
  }

  /** Trusted application entry; never accepts a caller identity from plugin input. */
  executeHost(
    id: string,
    input: unknown,
    context: ToolContext,
    request: PluginUiRequest,
  ): Promise<unknown> {
    const entry = this.entries.get(id);
    if (!entry?.host) throw new Error("Host command required");
    return this.dispatcher.execute({
      caller: entry.owner,
      hostCaller: true,
      id,
      input,
      context,
      request,
      allowed: [id],
      depth: 0,
    });
  }

  authority(context: ToolContext): CommandAuthority | undefined {
    return this.dispatcher.authority(context);
  }
  currentContext(): ToolContext | undefined {
    return this.dispatcher.currentContext();
  }
  withBackgroundContext<T>(context: ToolContext, operation: () => T): T {
    return this.dispatcher.withBackgroundContext(context, operation);
  }
  admitTask(
    owner: string,
    id: string,
    input: unknown,
    context: ToolContext,
    request: PluginUiRequest,
    authority?: CommandAuthority,
  ): AbortSignal {
    const entry = this.dispatcher.admit({
      ...authority,
      caller: owner,
      id,
      input,
      context,
      request,
      allowed: [id],
      depth: 0,
    });
    return AbortSignal.any([
      entry.signal,
      ...(!entry.host && this.scopeSignal
        ? [this.scopeSignal(entry.owner, context.projectId ?? "")]
        : []),
    ]);
  }
  executeTask(
    owner: string,
    id: string,
    input: unknown,
    context: ToolContext,
    request: PluginUiRequest,
    task: import("@modera/contracts").TaskContext,
    authority?: CommandAuthority,
  ): Promise<unknown> {
    return this.dispatcher.execute({
      ...authority,
      caller: owner,
      id,
      input,
      context: { ...context, signal: task.signal },
      request,
      allowed: [id],
      depth: 0,
      task,
      awaitSettlement: true,
    });
  }
  bound(owner: string, id: string): PluginCommandContribution {
    const entry = this.entries.get(id);
    if (
      !entry ||
      (entry.owner !== owner &&
        (!this.mayCall(owner, id) || entry.command.visibility !== "public")) ||
      !entry.command.run
    )
      throw new Error("Unknown surface command: " + id);
    return entry.command;
  }
}
