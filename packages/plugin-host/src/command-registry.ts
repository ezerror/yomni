import { isHostNamespace } from "./host-namespace";
import type {
  PluginCommandContribution,
  PluginCommandDescriptor,
  ToolContext,
  PluginUiRequest,
  PluginPermission,
} from "@yomni/contracts";
import Ajv, { type ValidateFunction } from "ajv";
import {
  CommandDispatcher,
  backgroundCommandAuthority,
  type CommandCall,
  type CommandEntry,
  type CommandAuthority,
  type ProviderCall,
} from "./command-dispatcher";
import { z } from "zod";

const accountMenuSchema = z
  .object({
    title: z.string().min(1),
    locales: z
      .record(z.object({ title: z.string().optional() }).strict())
      .optional(),
  })
  .strict();

/** Copy declaration data without cloning or freezing plugin handler functions. */
function snapshotCommand(
  command: PluginCommandContribution,
): PluginCommandContribution {
  if (!command || typeof command !== "object")
    throw new Error("Invalid plugin command");
  if ("execute" in command)
    throw new Error("Command execute is not supported; register run");
  const { run, resolveAccountMenu, ...metadata } = command;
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
    run,
    ...(resolveAccountMenu ? { resolveAccountMenu } : {}),
  });
}

/** Activation-owned commands; disabling a plugin disposes its entries. */
export class CommandRegistry {
  describe(projectId = "") {
    return [...this.entries.values()]
      .filter((entry) => !entry.signal.aborted)
      .map(({ owner, command }) => {
        const {
          run: _run,
          resolveAccountMenu: _resolve,
          ...definition
        } = command;
        return {
          owner,
          definition: structuredClone(definition),
          available: this.available(owner, projectId),
        };
      });
  }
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
    private readonly resourceSignal?: (
      owner: string,
      context: import("@yomni/contracts").ToolContext,
    ) => AbortSignal,
    private readonly mayCall: (owner: string, id: string) => boolean = () =>
      true,
    retainExecution: (owner: string, work: Promise<unknown>) => void = () => {},
  ) {
    this.dispatcher = new CommandDispatcher(
      (id) => this.entries.get(id),
      available,
      grantedPermissions,
      resourceSignal,
      mayCall,
      (owner, command, provider, context) =>
        this.providerPolicy(owner, command, provider, context),
      (call) => {
        const active = this.approvedDelegations.get(call);
        if (active && !active()) throw new Error("Provider delegation expired");
        return !!active;
      },
      retainExecution,
    );
  }

  register(
    owner: string,
    commands: readonly PluginCommandContribution[],
    signal: AbortSignal,
    host = false,
    usable?: (context: ToolContext) => boolean,
  ): () => void {
    if (host !== isHostNamespace(owner))
      throw new Error("Host command namespace is reserved");
    const definitions = commands.map(snapshotCommand);
    const ids = new Set<string>();
    const schemas = new Map<PluginCommandContribution, ValidateFunction>();
    for (const command of definitions) {
      if (command?.accountMenu) accountMenuSchema.parse(command.accountMenu);
      if (
        command.resolveAccountMenu !== undefined &&
        (!command.accountMenu ||
          typeof command.resolveAccountMenu !== "function")
      )
        throw new Error("Account menu resolver requires menu metadata");
      if (
        !command ||
        typeof command.id !== "string" ||
        (host
          ? !isHostNamespace(command.id)
          : !command.id.startsWith(owner + ".")) ||
        ids.has(command.id) ||
        this.entries.has(command.id) ||
        typeof command.title !== "string" ||
        !command.title.trim() ||
        (command.category !== undefined &&
          typeof command.category !== "string") ||
        (command.kind !== undefined &&
          !["action", "navigation", "help"].includes(command.kind)) ||
        !Array.isArray(command.keywords ?? []) ||
        (command.keywords ?? []).some((word) => typeof word !== "string") ||
        (command.visibility !== undefined &&
          !["private", "public"].includes(command.visibility)) ||
        typeof command.run !== "function"
      )
        throw new Error("Invalid plugin command");
      ids.add(command.id);
      if (!command.inputSchema || !Array.isArray(command.requiredPermissions))
        throw new Error("Commands require schema and permissions");
      schemas.set(command, this.validator.compile(command.inputSchema));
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

  /** Menu placement is explicit; every entry uses the same dispatcher. */
  list(projectId: string): PluginCommandDescriptor[] {
    return [...this.entries.values()]
      .filter(
        (entry) =>
          !!entry.command.accountMenu &&
          !entry.signal.aborted &&
          this.available(entry.owner, projectId),
      )
      .map(({ owner, command }) => {
        let accountMenu = command.accountMenu!;
        if (command.resolveAccountMenu) {
          try {
            const resolved = command.resolveAccountMenu({ projectId });
            accountMenuSchema.parse(resolved);
            accountMenu = resolved;
          } catch (error) {
            console.warn("Plugin account menu label unavailable", error);
          }
        }
        return {
          id: command.id,
          owner,
          title: command.title,
          accountMenu: structuredClone(accountMenu),
          keywords: command.keywords ?? [],
          ...(command.category ? { category: command.category } : {}),
          ...(command.kind ? { kind: command.kind } : {}),
        };
      });
  }

  /** Host menu entry point; authority still comes from the live registration. */
  async execute(
    id: string,
    projectId: string | undefined,
    sessionId: string,
    options?: { signal?: AbortSignal; locale?: string },
  ): Promise<void> {
    const entry = this.entries.get(id);
    if (
      !entry ||
      !entry.command.accountMenu ||
      entry.signal.aborted ||
      !this.available(entry.owner, projectId ?? "")
    )
      throw new Error("Command unavailable");
    await this.executeBound(
      entry.owner,
      id,
      {},
      {
        ...(projectId ? { projectId } : {}),
        sessionId,
        runId: "user-interface",
        signal: options?.signal
          ? AbortSignal.any([entry.signal, options.signal])
          : entry.signal,
      },
      {
        id: "account-menu",
        ...(projectId ? { projectId } : {}),
        sessionId,
        locale: options?.locale ?? "en",
      },
      [id],
    );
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
  withRetargetedContext<T>(
    source: ToolContext,
    target: ToolContext,
    operation: () => T,
  ): T {
    return this.dispatcher.withRetargetedContext(source, target, operation);
  }
  currentContext(): ToolContext | undefined {
    return this.dispatcher.currentContext();
  }
  withoutInvocation<T>(operation: () => T): T {
    return this.dispatcher.withoutInvocation(operation);
  }
  withBackgroundContext<T>(
    context: ToolContext,
    operation: () => T,
    parent?: ToolContext | null,
  ): T {
    return this.dispatcher.withBackgroundContext(context, operation, parent);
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
      ...(!entry.host && this.resourceSignal
        ? [this.resourceSignal(entry.owner, context)]
        : []),
    ]);
  }
  executeTask(
    owner: string,
    id: string,
    input: unknown,
    context: ToolContext,
    request: PluginUiRequest,
    task: import("@yomni/contracts").TaskContext,
    authority?: CommandAuthority,
  ): Promise<unknown> {
    return this.dispatcher.execute({
      ...backgroundCommandAuthority(authority),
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
