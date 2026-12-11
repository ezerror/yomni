import { isHostNamespace } from "./host-namespace";
import Ajv, { type ValidateFunction } from "ajv";
import type {
  PluginCapabilityDefinition,
  PluginProviderContribution,
  PluginCapabilityReference,
  PluginProviderSnapshot,
  PluginUiRequest,
  ToolContext,
  PluginPermission,
} from "@yomni/contracts";
import { cancellable } from "./lifecycle";
import { capabilitySchema, providerSchema } from "./declarations-schema";
import type { CommandRegistry } from "./command-registry";
import type { ProviderCall } from "./command-dispatcher";
const key = (id: string, version: number) => `${id}@${version}`;
interface Definition {
  owner: string;
  value: PluginCapabilityDefinition;
  signal: AbortSignal;
  host: boolean;
  promptForConsent: boolean;
  validate: ValidateFunction;
}
interface Implementation {
  host: boolean;
  owner: string;
  value: PluginProviderContribution;
  signal: AbortSignal;
}
export interface ProviderApprovalLease {
  readonly signal: AbortSignal;
  active(): boolean;
  release(): void;
}
export interface ProviderDelegationRequest {
  readonly source: string;
  readonly sourceHost: boolean;
  readonly promptForConsent: boolean;
  readonly capability: PluginCapabilityDefinition;
  readonly provider: PluginProviderContribution & { owner: string };
  readonly command: {
    inputSchema: unknown;
    requiredPermissions: readonly PluginPermission[];
    readOnly: boolean;
  };
  readonly input: unknown;
  readonly context: ToolContext;
  readonly request: PluginUiRequest;
  active(): boolean;
}
export interface ProviderPreferences {
  approve?(
    request: ProviderDelegationRequest,
  ): Promise<ProviderApprovalLease | undefined>;
  get(id: string, version: number): string | undefined;
  set(id: string, version: number, provider: string | undefined): Promise<void>;
  choose(
    capability: PluginCapabilityDefinition,
    providers: PluginProviderSnapshot["providers"],
    signal: AbortSignal,
  ): Promise<{ id: string; remember: boolean } | undefined>;
  changed(): void;
}
/** Data-only routing. Every implementation executes through the existing command dispatcher. */
/** Metadata preference scope. Reading a provider directory never creates a run or session. */
export interface ProviderCatalogScope {
  readonly projectId?: string;
  readonly sessionId?: string;
  readonly signal: AbortSignal;
}
export class ProviderRegistry {
  private readonly definitions = new Map<string, Definition>();
  private readonly implementations = new Map<string, Implementation>();
  private readonly validator = new Ajv({ strict: false, allErrors: true });
  private preferences?: ProviderPreferences;
  constructor(
    private readonly commands: CommandRegistry,
    private readonly available: (owner: string, projectId?: string) => boolean,
    private readonly consumes: (
      owner: string,
      id: string,
      version: number,
    ) => boolean,
  ) {
    commands.useProviderPolicy((owner, command, ref, context) =>
      this.authorizes(owner, command, ref, context),
    );
  }
  configure(preferences: ProviderPreferences): void {
    this.preferences = preferences;
  }
  register(
    owner: string,
    capabilities: readonly PluginCapabilityDefinition[],
    providers: readonly PluginProviderContribution[],
    signal: AbortSignal,
    host = false,
    options?: { promptForConsent: false },
  ): () => void {
    if (host !== isHostNamespace(owner) || (options && !host))
      throw new Error("Host capability namespace is reserved");
    const lifetime = new AbortController();
    const registrationSignal = AbortSignal.any([signal, lifetime.signal]);
    const definitions = capabilities.map((input): [string, Definition] => {
      const value = capabilitySchema.parse(structuredClone(input));
      if (!value.id.startsWith(owner + "."))
        throw new Error("Capability namespace is not owned");
      return [
        key(value.id, value.version),
        {
          owner,
          value,
          signal: registrationSignal,
          host,
          promptForConsent: options?.promptForConsent ?? true,
          validate: this.validator.compile(value.inputSchema),
        },
      ];
    });
    const implementations = providers.map((input): [string, Implementation] => {
      const value = providerSchema.parse(structuredClone(input));
      if (
        !value.id.startsWith(owner + ".") ||
        !value.command.startsWith(owner + ".")
      )
        throw new Error("Provider namespace is not owned");
      if (this.commands.bound(owner, value.command).visibility !== "public")
        throw new Error("Provider command must be public");
      return [value.id, { owner, value, signal: registrationSignal, host }];
    });
    if (
      new Set(definitions.map(([id]) => id)).size !== definitions.length ||
      definitions.some(([id]) => this.definitions.has(id)) ||
      new Set(implementations.map(([id]) => id)).size !==
        implementations.length ||
      implementations.some(([id]) => this.implementations.has(id))
    )
      throw new Error("Duplicate provider registration");
    for (const [id, value] of definitions) this.definitions.set(id, value);
    for (const [id, value] of implementations)
      this.implementations.set(id, value);
    return () => {
      lifetime.abort(new Error("Provider registration disposed"));
      for (const [id, value] of definitions)
        if (this.definitions.get(id) === value) this.definitions.delete(id);
      for (const [id, value] of implementations)
        if (this.implementations.get(id) === value)
          this.implementations.delete(id);
    };
  }
  private definition(
    id: string,
    version: number,
    context: Pick<ToolContext, "projectId">,
  ): Definition | undefined {
    const entry = this.definitions.get(key(id, version));
    return entry &&
      !entry.signal.aborted &&
      (entry.host || this.available(entry.owner, context.projectId))
      ? entry
      : undefined;
  }
  private hostOwner(owner: string): boolean {
    return (
      this.commands.isHostOwner(owner) ||
      [...this.definitions.values(), ...this.implementations.values()].some(
        (entry) => entry.host && entry.owner === owner && !entry.signal.aborted,
      )
    );
  }
  private allowed(owner: string, definition: Definition): boolean {
    return (
      this.hostOwner(owner) ||
      owner === definition.owner ||
      this.consumes(owner, definition.value.id, definition.value.version)
    );
  }
  private host(owner: string): boolean {
    return this.hostOwner(owner);
  }
  private authorizes(
    owner: string,
    command: string,
    ref: ProviderCall,
    context: ToolContext,
  ): boolean {
    const definition = this.definition(ref.id, ref.version, context);
    const provider = this.implementations.get(ref.provider);
    return (
      !!definition &&
      this.allowed(owner, definition) &&
      (this.host(owner) || this.available(owner, context.projectId)) &&
      !!provider &&
      !provider.signal.aborted &&
      (provider.host || this.available(provider.owner, context.projectId)) &&
      provider.value.capability === ref.id &&
      provider.value.version === ref.version &&
      provider.value.command === command
    );
  }
  private candidates(
    owner: string,
    definition: Definition,
    context: ToolContext,
    request: PluginUiRequest,
    budget?: readonly PluginPermission[],
  ): Implementation[] {
    if (!this.allowed(owner, definition) || context.signal.aborted) return [];
    return [...this.implementations.values()].filter((entry) =>
      this.commands.isDelegationAvailable(
        owner,
        entry.value.command,
        { ...definition.value, provider: entry.value.id },
        context,
        request,
        this.host(owner),
      ),
    );
  }
  isAvailable(
    owner: string,
    id: string,
    version: number,
    context: ToolContext,
    request: PluginUiRequest,
    allowed: readonly PluginCapabilityReference[],
    budget?: readonly PluginPermission[],
  ): boolean {
    const definition = this.definition(id, version, context);
    return (
      !!definition &&
      allowed.some((ref) => ref.id === id && ref.version === version) &&
      this.candidates(owner, definition, context, request, budget).length > 0
    );
  }
  catalog(context: ProviderCatalogScope): PluginProviderSnapshot[] {
    return [...this.definitions.values()]
      .filter(
        (entry) =>
          this.definition(entry.value.id, entry.value.version, context) ===
          entry,
      )
      .map((entry) => ({
        id: entry.value.id,
        version: entry.value.version,
        title: entry.value.title,
        ...(entry.value.locales
          ? { locales: structuredClone(entry.value.locales) }
          : {}),
        selected: this.preferences?.get(entry.value.id, entry.value.version),
        providers: [...this.implementations.values()]
          .filter(
            (provider) =>
              provider.value.capability === entry.value.id &&
              provider.value.version === entry.value.version &&
              !provider.signal.aborted &&
              (provider.host ||
                this.available(provider.owner, context.projectId)) &&
              (provider.host
                ? this.commands.isProviderAvailable(
                    provider.owner,
                    provider.value.command,
                    {
                      id: entry.value.id,
                      version: entry.value.version,
                      provider: provider.value.id,
                    },
                    context as ToolContext,
                    {
                      id: "settings.providers",
                      ...(context.sessionId
                        ? { sessionId: context.sessionId }
                        : {}),
                      locale: "en",
                    } as PluginUiRequest,
                    true,
                  )
                : this.commands.isAvailable(
                    provider.owner,
                    provider.value.command,
                    context as ToolContext,
                    {
                      id: "settings.providers",
                      ...(context.sessionId
                        ? { sessionId: context.sessionId }
                        : {}),
                      locale: "en",
                    } as PluginUiRequest,
                    [provider.value.command],
                  )),
          )
          .map((provider) => ({
            id: provider.value.id,
            title: provider.value.title,
          })),
      }));
  }
  async select(
    id: string,
    version: number,
    provider: string | undefined,
    context: ProviderCatalogScope,
  ): Promise<void> {
    const capability = this.catalog(context).find(
      (entry) => entry.id === id && entry.version === version,
    );
    if (
      !capability ||
      (provider && !capability.providers.some((entry) => entry.id === provider))
    )
      throw new Error("Provider unavailable");
    if (!this.preferences) throw new Error("Provider preferences unavailable");
    context.signal.throwIfAborted();
    await this.preferences.set(id, version, provider);
    context.signal.throwIfAborted();
    this.preferences.changed();
  }
  async execute(
    owner: string,
    id: string,
    version: number,
    input: unknown,
    context: ToolContext,
    request: PluginUiRequest,
    allowed: readonly PluginCapabilityReference[],
    budget?: readonly PluginPermission[],
    sourceSignal: AbortSignal = context.signal,
    /** Host preparation runs after consent has been granted for the original input. */
    prepareInput?: (input: unknown, signal: AbortSignal) => Promise<unknown>,
  ): Promise<unknown> {
    const definition = this.definition(id, version, context);
    if (
      !definition ||
      !allowed.some((ref) => ref.id === id && ref.version === version) ||
      !this.allowed(owner, definition)
    )
      throw new Error("Capability unavailable");
    const selectedInput = structuredClone(input);
    if (!definition.validate(selectedInput))
      throw new Error("Invalid capability input");
    const candidates = this.candidates(
      owner,
      definition,
      context,
      request,
      budget,
    );
    if (!candidates.length) throw new Error("Provider unavailable");
    const saved = this.preferences?.get(id, version);
    let provider = candidates.find((entry) => entry.value.id === saved);
    const lifetime = AbortSignal.any([
      context.signal,
      sourceSignal,
      definition.signal,
    ]);
    if (!provider && !saved && candidates.length === 1)
      provider = candidates[0];
    if (!provider) {
      if (!this.preferences) throw new Error("Provider selection required");
      const selected = await cancellable(
        this.preferences.choose(
          definition.value,
          candidates.map((entry) => ({
            id: entry.value.id,
            title: entry.value.title,
          })),
          lifetime,
        ),
        lifetime,
      );
      lifetime.throwIfAborted();
      if (!selected) return undefined;
      provider = candidates.find((entry) => entry.value.id === selected.id);
      if (
        !provider ||
        !this.candidates(owner, definition, context, request, budget).includes(
          provider,
        )
      )
        throw new Error("Provider unavailable");
      if (selected.remember) {
        await this.preferences.set(id, version, provider.value.id);
        this.preferences.changed();
      }
    }
    const chosen = provider;
    const command = this.commands.bound(chosen.owner, chosen.value.command);
    const authority = this.commands.authority(context);
    const source = authority?.callers?.[0] ?? owner;
    const active = () => {
      try {
        return (
          !lifetime.aborted &&
          !chosen.signal.aborted &&
          this.definitions.get(key(id, version)) === definition &&
          this.implementations.get(chosen.value.id) === chosen &&
          this.commands.bound(chosen.owner, chosen.value.command) === command &&
          (this.host(source) || this.available(source, context.projectId)) &&
          this.candidates(owner, definition, context, request).includes(chosen)
        );
      } catch {
        return false;
      }
    };
    if (!this.preferences?.approve)
      throw new Error("Provider approval unavailable");
    const approvalSignal = AbortSignal.any([lifetime, chosen.signal]);
    const lease = await cancellable(
      this.preferences.approve({
        source,
        sourceHost: this.host(source),
        promptForConsent: definition.promptForConsent,
        capability: structuredClone(definition.value),
        provider: { ...structuredClone(chosen.value), owner: chosen.owner },
        command: {
          inputSchema: command.inputSchema,
          requiredPermissions: command.requiredPermissions ?? [],
          readOnly: !!command.readOnly,
        },
        input: structuredClone(selectedInput),
        context: { ...context, signal: approvalSignal },
        request,
        active,
      }),
      approvalSignal,
    );
    if (!lease) return undefined;
    try {
      const signal = AbortSignal.any([approvalSignal, lease.signal]);
      signal.throwIfAborted();
      if (!active() || !lease.active())
        throw new Error("Provider delegation expired");
      let providerInput = selectedInput;
      if (prepareInput) {
        providerInput = structuredClone(await cancellable(prepareInput(selectedInput, signal), signal));
        if (!definition.validate(providerInput))
          throw new Error("Invalid prepared capability input");
        signal.throwIfAborted();
        if (!active() || !lease.active())
          throw new Error("Provider delegation expired");
      }
      const result = await this.commands.executeDelegatedProvider(
        owner,
        chosen.value.command,
        { id, version, provider: chosen.value.id },
        providerInput,
        context,
        request,
        this.host(owner),
        signal,
        () => active() && lease.active(),
      );
      signal.throwIfAborted();
      if (!active() || !lease.active())
        throw new Error("Provider delegation expired");
      return result;
    } finally {
      lease.release();
    }
  }
}
