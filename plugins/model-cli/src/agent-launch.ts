import { randomUUID } from "node:crypto";
import { terminalHandoffError } from "@yomni/contracts";
import { mkdir } from "node:fs/promises";
import { z } from "zod";
import type { ApprovalMode, ModelSelection } from "@yomni/contracts";
import type {
  AgentConnection,
  AgentLaunchApprovalMode,
  AgentLaunchCatalog,
  AgentLaunchCatalogItem,
  AgentLaunchPreferences,
  AgentLaunchResolution,
  AgentLaunchSurface,
  ConnectionAdapterDescriptor,
  ManagedTerminalAgentLaunch,
  ResolveAgentLaunchInput,
  TerminalAgentLaunch,
} from "@yomni/contracts/model-cli";
import type { ServiceBinding, ServiceCallContext } from "@yomni/contracts/plugin";
import {
  nativeAgentInstallUrls,
  terminalAgentPresets,
  terminalApprovalFlags,
} from "./agent-launch-presets";
import type { ConnectionService } from "./connection-service";
import { NativeThreadOwners } from "./cli-ownership";
import {
  codexAccountHome,
  inheritedCodexAccountKeys,
  inheritedCodexSessionKeys,
} from "./adapters/codex-launch-environment";
import {
  applyCodexTerminalModel,
  codexTerminalModelOptions,
} from "./codex-terminal-model";
import { runInput } from "./schemas";
import { terminalInitialPrompt } from "./terminal-initial-prompt";
import type { ManagedTerminalTarget } from "./managed-terminal";
import { codexApproval, codexTerminalArgs } from "./adapters/codex-permissions";

const agentId = z
  .string()
  .min(1)
  .max(125)
  .regex(/^[a-z0-9][a-z0-9:_-]*$/i);
const surface = z.enum(["chat", "terminal"]);
const approvalMode = z.enum(["own", "ask", "smart", "full"]);
const executable = z
  .string()
  .trim()
  .min(1)
  .max(4096)
  .refine((value) => !/[\0\r\n]/.test(value));
const args = z
  .array(
    z
      .string()
      .max(4096)
      .refine((value) => !value.includes("\0")),
  )
  .max(32);

export const launchCatalogInput = z
  .object({ refresh: z.boolean().optional() })
  .strict();
export const installAgentInput = z
  .object({ agentId, locale: z.string().max(35).optional() })
  .strict();
export const resolveAgentLaunchInput = z
  .object({
    agentId,
    surface: surface.optional(),
    continueConversation: z.boolean().optional(),
    initialPrompt: z.string().max(4096).refine((value) => !!value.trim() && !value.includes("\0")).optional(),
    selection: runInput.shape.selection
      .extend({
        model: z.string().min(1).max(200),
        cliReasoning: z.string().min(1).max(80).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export const terminalLaunchTicketInput = z
  .object({ ticket: z.string().uuid() })
  .strict();
export const managedTerminalLaunchInput = terminalLaunchTicketInput.extend({
  lifetime: z.instanceof(AbortSignal),
});
const launchPreferencesInput = z
  .object({
    revision: z.number().int().nonnegative().optional(),
    defaultSurface: surface,
    defaultAgentId: agentId.nullable(),
    approvalMode,
    overrides: z
      .record(
        agentId,
        z
          .object({
            surface: surface.optional(),
            enabled: z.boolean().optional(),
            executable: executable.optional(),
            args: args.optional(),
            approvalMode: approvalMode.optional(),
            windowsSandbox: z.literal("unelevated").optional(),
          })
          .strict(),
      )
      .refine((value) => Object.keys(value).length <= 500),
    customAgents: z
      .array(
        z
          .object({
            id: agentId.regex(/^custom:[0-9a-f-]+$/i),
            name: z.string().trim().min(1).max(80),
            executable,
            args,
          })
          .strict(),
      )
      .max(100),
  })
  .strict()
  .refine(
    ({ customAgents }) =>
      new Set(customAgents.map(({ id }) => id)).size === customAgents.length,
  );

export const defaultLaunchPreferences: AgentLaunchPreferences = {
  revision: 0,
  defaultSurface: "chat",
  defaultAgentId: null,
  approvalMode: "own",
  overrides: {},
  customAgents: [],
};

interface AgentDefinition {
  id: string;
  name: string;
  executable: string;
  chatHarnessId?: string | undefined;
  terminalProvider?: ServiceBinding | undefined;
  terminalHandoff?: boolean | undefined;
  args?: readonly string[] | undefined;
  adapter?: ConnectionAdapterDescriptor | undefined;
  connections?: readonly AgentConnection[] | undefined;
  chatOnly?: boolean | undefined;
  installUrl?: string | undefined;
  custom?: boolean | undefined;
}

interface LaunchItem {
  catalog: AgentLaunchCatalogItem;
  terminalExecutable?: string | undefined;
  terminalProvider?: ServiceBinding | undefined;
  selection?: ModelSelection | undefined;
  terminalFlags: Partial<Record<ApprovalMode, readonly string[]>>;
  configuredApprovalMode: AgentLaunchApprovalMode;
  chatApprovals: boolean;
}

interface LaunchTicket {
  agentId: string;
  projectId: string | undefined;
  expires: number;
  prompt?: ReturnType<typeof terminalInitialPrompt> | undefined;
  selection?: ModelSelection | undefined;
  sessionId?: string | undefined;
  resume?: import("./session-history-resume").HistoryResume;
}

const ticketLifetimeMs = 30_000;
const chatApprovalModes: readonly ApprovalMode[] = ["ask", "smart", "full"];

export class CliAgentLaunchService {
  private readonly tickets = new Map<string, LaunchTicket>();

  constructor(
    private readonly connections: ConnectionService,
    private readonly chatHarnessId?: (adapterId: string) => string | undefined,
    private readonly providerAvailable?: (binding: ServiceBinding) => boolean,
  ) {}

  async codexWindowsSandbox() {
    if (process.platform !== "win32") return undefined;
    return (await this.connections.store.agentLaunchPreferences(defaultLaunchPreferences)).overrides.codex?.windowsSandbox;
  }

  // Only display requests may reuse recent probes. Launch and explicit
  // refresh paths always resolve the executable against the current machine.
  private probes?: {
    expiry: number;
    pending?: ReturnType<ConnectionService["catalogProbe"]>;
    results: Map<string, string | undefined>;
  };

  async catalog(reuseProbes = false): Promise<AgentLaunchCatalog> {
    const { preferences, items } = await this.snapshot(reuseProbes);
    const agents = items.map((item) => item.catalog);
    const launchable = agents.filter(
      (agent) =>
        agent.enabled &&
        (agent.surface === "chat" ? agent.chatReady : agent.terminalReady),
    );
    return {
      preferences,
      agents,
      effectiveDefaultAgentId:
        launchable.find(({ id }) => id === preferences.defaultAgentId)?.id ??
        launchable[0]?.id ??
        null,
    };
  }

  async save(raw: unknown): Promise<AgentLaunchCatalog> {
    const input = launchPreferencesInput.parse(raw);
    const definitions = await this.definitions(input);
    const validIds = new Set(definitions.map(({ id }) => id));
    const overrides = Object.fromEntries(
      Object.entries(input.overrides).filter(
        ([id, override]) =>
          validIds.has(id) &&
          Object.values(override).some((value) => value !== undefined),
      ),
    );
    const id = input.defaultAgentId;
    await this.connections.store.saveAgentLaunchPreferences(
      defaultLaunchPreferences,
      {
        ...input,
        overrides,
        defaultAgentId:
          id && validIds.has(id) && overrides[id]?.enabled !== false
            ? id
            : null,
      },
    );
    return this.catalog();
  }

  async resolve(
    input: ResolveAgentLaunchInput,
    scope: {
      projectId: string | undefined;
      sessionId?: string | undefined;
      authorizeTerminal(): void;
      prepareCodexSandbox?(executable: string, home?: string): Promise<void>;
    },
  ): Promise<AgentLaunchResolution> {
    const item = await this.item(input.agentId);
    const agent = item.catalog;
    const surface = input.surface ?? agent.surface;
    if (input.initialPrompt !== undefined && (
      input.surface !== "terminal" || input.continueConversation || input.selection ||
      (agent.id !== "claude" && agent.id !== "grok")
    )) throw new Error("Use an initial prompt only with a new Claude or Grok terminal.");
    if (
      input.continueConversation &&
      (surface !== "terminal" ||
        !input.selection ||
        (agent.terminalModelAdapterId === "codex" && !!input.selection.harness) ||
        !scope.sessionId ||
        !agent.terminalHandoff)
    ) throw terminalHandoffError("TERMINAL_CONNECTION", "This agent cannot continue the conversation in Terminal");
    if (input.selection && input.surface !== "terminal")
      throw new Error("Select Terminal to use a native terminal model");
    if (!agent.surfaces.includes(surface))
      throw new Error("This agent does not support that launch mode");
    const mode = effectiveApproval(surface, item);
    const base = {
      agentId: agent.id,
      name: agent.name,
      ...(agent.adapterId ? { adapterId: agent.adapterId } : {}),
      ...(mode !== "own" ? { approvalMode: mode } : {}),
    };
    if (surface === "chat")
      return {
        ...base,
        surface,
        ...(item.selection ? { selection: item.selection } : {}),
        ...(agent.custom && item.selection
          ? { chatProfileId: item.selection.profileId }
          : {}),
      };
    scope.authorizeTerminal();
    let codexSelection: Awaited<ReturnType<CliAgentLaunchService["terminalModel"]>> | undefined;
    if (input.selection?.harness) {
      this.validateManagedSelection(item, input.selection);
    } else if (input.selection) {
      codexSelection = await this.terminalModel(item, input.selection);
    } else if (!item.terminalExecutable) {
      throw new Error(
        agent.terminalHarnessId
          ? "Choose a model to open this agent in Terminal"
          : "Install the agent CLI or configure its executable path",
      );
    }
    // Setup can require an explicit user decision. Resolve it before creating a
    // short-lived ticket and mounting the terminal surface.
    const codexExecutable = codexSelection?.executable ?? item.terminalExecutable;
    if (agent.adapterId === "codex" && !input.selection?.harness && codexExecutable)
      await scope.prepareCodexSandbox?.(codexExecutable, codexSelection?.home);
    const ticket = this.issue({
      agentId: agent.id,
      projectId: scope.projectId,
      ...(input.selection ? { selection: input.selection } : {}),
      ...(input.continueConversation ? { sessionId: scope.sessionId } : {}),
      ...(input.initialPrompt !== undefined && item.terminalExecutable
        ? { prompt: terminalInitialPrompt(agent, item.terminalExecutable, input.initialPrompt) }
        : {}),
    });
    return { ...base, surface, ticket };
  }

  prepareHistoryResume(resume: import("./session-history-resume").HistoryResume, projectId: string | undefined, sessionId?: string) {
    return this.issue({ agentId: resume.agentId, projectId, sessionId, resume });
  }

  private issue(launch: Omit<LaunchTicket, "expires">) {
    const now = Date.now();
    for (const [ticket, value] of this.tickets)
      if (value.expires <= now) this.tickets.delete(ticket);
    if (this.tickets.size >= 256)
      throw new Error("Too many agent launches are pending");
    const ticket = randomUUID();
    this.tickets.set(ticket, { ...launch, expires: now + ticketLifetimeMs });
    return ticket;
  }

  async redeem(
    ticket: string,
    projectId?: string,
    prepareManaged?: (
      target: ManagedTerminalTarget,
      selection: ModelSelection,
    ) => Promise<ManagedTerminalAgentLaunch>,
    sessionId?: string,
    context?: ServiceCallContext,
    onStarted?: (sessionId: string, name: string) => Promise<void>,
    lifetime?: AbortSignal,
  ): Promise<TerminalAgentLaunch | ManagedTerminalAgentLaunch> {
    const launch = this.tickets.get(ticket);
    if (
      !launch ||
      launch.projectId !== projectId ||
      (launch.sessionId !== undefined && launch.sessionId !== sessionId) ||
      launch.expires <= Date.now()
    )
      throw terminalHandoffError("TERMINAL_EXPIRED", "Agent launch has expired. Open the agent again.");
    this.tickets.delete(ticket);
    const boundSession = launch.sessionId;
    const trackStart = <T extends TerminalAgentLaunch>(program: T, name = program.name): T =>
      boundSession && onStarted
        ? { ...program, onStarted: () => onStarted(boundSession, name) }
        : program;
    if (launch.resume) {
      const resume = launch.resume;
      if (!resume.nativeThread) return this.historyProgram(resume, context);
      if (!lifetime)
        throw terminalHandoffError("TERMINAL_UNAVAILABLE", "Open the session in a terminal that supports native resume.");
      lifetime.throwIfAborted();
      const owners = resume.agentId === "codex" ? this.connections.codexThreads
        : new NativeThreadOwners(this.connections.store.root, resume.agentId, () =>
          terminalHandoffError("TERMINAL_BUSY", "Finish the active CLI turn or close the other terminal first."));
      const lease = owners.open(resume.nativeThread.home);
      try {
        lease.claim(resume.nativeThread.id);
        const program = await this.historyProgram(resume, context);
        lifetime.throwIfAborted();
        // The abort starts shutdown. Retain ownership until the PTY has
        // actually exited, including when closing interrupts a running turn.
        return { ...program, signal: lifetime, async release() { lease.close(); } };
      } catch (error) {
        lease.close();
        throw error;
      }
    }
    const item = await this.item(launch.agentId);
    const { catalog } = item;
    const defaults = catalog.terminalLaunchArgs ?? catalog.args;
    const prompt = launch.prompt;
    if (prompt && (
      item.terminalExecutable !== prompt.executable || defaults.length !== prompt.args.length ||
      defaults.some((arg, index) => arg !== prompt.args[index])
    )) throw new Error("The terminal command changed. Open the agent again.");
    if (launch.sessionId && launch.selection && !launch.selection.harness) {
      if (!prepareManaged) throw new Error("This conversation requires a managed terminal");
      const selected = await this.terminalModel(item, launch.selection);
      return trackStart(await prepareManaged({
        name: catalog.name, executable: selected.executable, args: defaults, continueConversation: true,
        approvalMode: catalog.approvalMode,
      }, launch.selection), catalog.name);
    }
    if (launch.selection?.harness) {
      this.validateManagedSelection(item, launch.selection);
      if (!prepareManaged)
        throw new Error("This model requires a managed terminal");
      return trackStart(await prepareManaged(
        {
          name: catalog.name,
          executable: item.terminalExecutable,
          args: defaults,
          provider: item.terminalProvider,
          continueConversation: launch.sessionId !== undefined,
          approvalMode: catalog.approvalMode,
        },
        launch.selection,
      ), catalog.name);
    }
    const selected = launch.selection
      ? await this.terminalModel(item, launch.selection)
      : undefined;
    const executable = selected?.executable ?? item.terminalExecutable;
    if (!executable)
      throw new Error("Install the agent CLI or configure its executable path");
    const native = this.connections.resolveAgentExecutable(executable);
    const env: Record<string, string | null> = { ...native.env };
    if (catalog.adapterId === "codex")
      for (const key of inheritedCodexSessionKeys()) env[key] = null;
    if (selected?.home) {
      await mkdir(selected.home, { recursive: true });
      for (const key of inheritedCodexAccountKeys()) env[key] = null;
      env.CODEX_HOME = selected.home;
    }
    const args = selected ? applyCodexTerminalModel(defaults, selected.options) : defaults;
    const terminalArgs = catalog.adapterId === "codex"
      ? codexTerminalArgs(args,
          context ? await this.connections.terminalCodexApproval(context, catalog.approvalMode) : codexApproval(catalog.approvalMode),
          context ? await this.connections.prepareStandaloneCodexSandbox(executable, selected?.home, context) : await this.codexWindowsSandbox())
      : args;
    return trackStart({
      name: catalog.name,
      executable: native.executable,
      ...(catalog.adapterId === "pi" ? { shiftEnter: "csi-u" as const } : {}),
      args: [...native.args, ...terminalArgs, ...(prompt?.suffix ?? [])],
      ...(Object.keys(env).length ? { env } : {}),
    });
  }

  private validateManagedSelection(item: LaunchItem, selection: ModelSelection) {
    if (!item.catalog.terminalHarnessId ||
        item.catalog.terminalHarnessId !== selection.harness)
      throw terminalHandoffError("TERMINAL_CONNECTION", "Choose a model supported by this agent in Terminal");
  }

  private async terminalModel(item: LaunchItem, selection: ModelSelection) {
    const adapter = item.catalog.terminalModelAdapterId;
    if (adapter !== "codex" || selection.harness)
      throw terminalHandoffError("TERMINAL_CONNECTION",
        "Choose a native Codex connection to use this model in Terminal",
      );
    const connection = (await this.connections.store.list()).find(
      ({ id }) => id === selection.profileId,
    );
    if (!connection?.enabled || connection.adapterId !== adapter)
      throw terminalHandoffError("TERMINAL_CONNECTION",
        "Choose an enabled native Codex connection to use this model in Terminal",
      );
    const executable = this.connections.findAgentExecutable(
      connection.executable,
    );
    if (!executable)
      throw terminalHandoffError("TERMINAL_EXECUTABLE",
        "The selected Codex connection's executable is unavailable",
      );
    return {
      executable,
      home: codexAccountHome(this.connections.store.root, connection),
      options: codexTerminalModelOptions(connection, selection),
    };
  }

  private async historyProgram(
    resume: import("./session-history-resume").HistoryResume, context?: ServiceCallContext,
  ): Promise<TerminalAgentLaunch> {
    const configured = await this.item(resume.agentId).catch(() => undefined);
    const executable = configured?.terminalExecutable ?? this.connections.findAgentExecutable(resume.executable);
    if (!executable) throw new Error("Install the agent CLI or configure its executable path");
    const native = this.connections.resolveAgentExecutable(executable);
    const env: Record<string, string | null> = { ...native.env };
    let args = resume.args;
    if (resume.agentId === "codex") {
      for (const key of [...inheritedCodexSessionKeys(), ...inheritedCodexAccountKeys()]) env[key] = null;
      const approval = configured?.catalog.approvalMode ?? "own";
      args = codexTerminalArgs(args,
        context ? await this.connections.terminalCodexApproval(context, approval) : codexApproval(approval),
        context ? await this.connections.prepareStandaloneCodexSandbox(executable, resume.env?.CODEX_HOME, context) : await this.codexWindowsSandbox(),
      );
    }
    return {
      name: configured?.catalog.name ?? resume.agentId,
      executable: native.executable,
      cwd: resume.cwd,
      args: [...native.args, ...args],
      env: { ...env, ...resume.env },
    };
  }

  private async selectedItem(id: string) {
    // Issuing and redeeming a ticket must re-check the chosen command, but
    // neither step needs to probe every other CLI on PATH.
    const preferences = await this.connections.store.agentLaunchPreferences(defaultLaunchPreferences);
    const definition = (await this.definitions(preferences)).find(item => item.id === id);
    return definition && this.entry(definition, preferences);
  }

  private async item(id: string): Promise<LaunchItem> {
    const item = await this.selectedItem(id);
    if (!item?.catalog.enabled)
      throw new Error("Agent is unavailable. Check Agent Launch settings.");
    return item;
  }

  async harnessExecutable(adapterId: string) {
    return (await this.selectedItem(adapterId))?.terminalExecutable;
  }

  // A single model list asks for each harness in parallel. Read the current
  // preferences and connections once, sharing only the in-flight display
  // inventory. The resolved paths are never redeemed as launch tickets.
  private displaying?: Promise<LaunchItem[]>;

  async displayExecutable(id: string, managed = false) {
    if (!this.displaying) {
      const request = this.snapshot(true).then(({ items }) => items).finally(() => {
        if (this.displaying === request) delete this.displaying;
      });
      this.displaying = request;
    }
    const item = (await this.displaying).find(({ catalog }) => catalog.id === id);
    if (managed && (!item?.catalog.enabled || !item.terminalProvider)) return undefined;
    return item?.terminalExecutable;
  }

  async managedTerminalExecutables(): Promise<ReadonlyMap<string, string>> {
    const preferences = await this.connections.store.agentLaunchPreferences(
      defaultLaunchPreferences,
    );
    const executables = new Map<string, string>();
    for (const preset of terminalAgentPresets) {
      if (!("terminalProvider" in preset)) continue;
      const { catalog, terminalExecutable } = this.entry(preset, preferences);
      if (catalog.enabled && terminalExecutable)
        executables.set(catalog.id, terminalExecutable);
    }
    return executables;
  }

  private async snapshot(reuseProbes: boolean) {
    if (!reuseProbes) delete this.displaying;
    const preferences = await this.connections.store.agentLaunchPreferences(
      defaultLaunchPreferences,
    );
    const definitions = await this.definitions(preferences);
    const now = performance.now();
    if (!reuseProbes || !this.probes || now >= this.probes.expiry) {
      this.probes = {
        expiry: now + 5000,
        pending: this.connections.catalogProbe(),
        results: new Map(),
      };
    }
    // Capture this generation: an older read finishing after an explicit
    // refresh must never write into the new catalog.
    const batch = this.probes;
    // The index includes whole PATH directories. Keep only the command
    // results after overlapping reads have captured their own lookup.
    const pending = batch.pending;
    const find = pending && await pending;
    if (pending) delete batch.pending;
    const probe = (command: string, adapterId = "") => {
      const key = JSON.stringify([command, adapterId]);
      if (!batch.results.has(key)) {
        const executable = find
          ? find(command, adapterId)
          : this.connections.findAgentExecutable(command, adapterId);
        batch.results.set(key, executable);
      }
      return batch.results.get(key);
    };
    const items = definitions.map((definition) =>
      this.entry(definition, preferences, probe),
    );
    return { preferences, items };
  }

  private async definitions(
    preferences: Pick<AgentLaunchPreferences, "customAgents">,
  ): Promise<AgentDefinition[]> {
    const adapters = this.connections.adapters();
    const connections = await this.connections.store.list();
    const presets = adapters
      .filter((adapter) => adapter.executable)
      .map((adapter) => ({
        id: adapter.id,
        name: adapter.name,
        executable: adapter.id === "vibe" ? "vibe" : adapter.executable,
        installUrl: nativeAgentInstallUrls[adapter.id],
        adapter,
        connections: connections.filter(
          ({ adapterId }) => adapterId === adapter.id,
        ),
      }));
    const customAdapter = adapters.find(({ id }) => id === "custom-acp");
    const customChat = customAdapter
      ? connections
          .filter(({ adapterId }) => adapterId === customAdapter.id)
          .map((connection) => ({
            id: `connection:${connection.id}`,
            name: connection.name,
            executable: connection.executable,
            adapter: customAdapter,
            connections: [connection],
            chatOnly: true,
            custom: true,
          }))
      : [];
    return [
      ...presets,
      ...terminalAgentPresets.filter(
        ({ id }) => !presets.some((agent) => agent.id === id),
      ),
      ...customChat,
      ...preferences.customAgents.map((entry) => ({ ...entry, custom: true })),
    ];
  }

  private entry(
    definition: AgentDefinition,
    preferences: AgentLaunchPreferences,
    probe: (command: string, adapterId?: string) => string | undefined =
      (command, adapterId) => this.connections.findAgentExecutable(command, adapterId),
  ): LaunchItem {
    const override = preferences.overrides[definition.id];
    const configuredTerminal =
      definition.id === "vibe"
        ? undefined
        : definition.connections?.find(
            (entry) =>
              entry.enabled &&
              !entry.launchManaged &&
              probe(entry.executable),
          )?.executable;
    const detectedExecutable = probe(
      definition.executable, definition.adapter?.id,
    );
    const defaultExecutable =
      detectedExecutable || !configuredTerminal
        ? definition.executable
        : configuredTerminal;
    const command = definition.chatOnly
      ? definition.executable
      : (override?.executable ?? defaultExecutable);
    const terminalExecutable = definition.chatOnly
      ? undefined
      : command === definition.executable
        ? detectedExecutable
        : probe(command);
    const adapter = definition.adapter;
    const chatHarnessId =
      definition.chatHarnessId ?? (adapter && this.chatHarnessId?.(adapter.id));
    const terminalProvider = definition.terminalProvider;
    const terminalHarnessId =
      ((terminalExecutable && terminalProvider && this.providerAvailable?.(terminalProvider)) ||
        (adapter?.id === "codex" && terminalExecutable))
        ? chatHarnessId
        : undefined;
    const terminalDefaultReady = Boolean(terminalExecutable);
    const terminalReady = terminalDefaultReady || Boolean(terminalHarnessId);
    const available = definition.connections?.filter(
      (entry) => entry.enabled && entry.models[0] && probe(entry.executable, adapter?.id),
    );
    const connection = available?.find(entry =>
      probe(entry.executable, adapter?.id) === terminalExecutable,
    ) ?? (override?.executable ? undefined : available?.[0]);
    const harnessChat = Boolean(terminalProvider && terminalHarnessId);
    const chatReady = !!connection || harnessChat;
    const installed =
      terminalReady ||
      !!detectedExecutable ||
      !!(
        adapter &&
        probe(adapter.executable || command)
      ) ||
      chatReady;
    const surfaces: AgentLaunchSurface[] = [];
    if (adapter || (definition.terminalHandoff && chatHarnessId)) surfaces.push("chat");
    if (!definition.chatOnly) surfaces.push("terminal");
    const preferred = override?.surface ?? preferences.defaultSurface;
    const surface =
      surfaces.includes(preferred) &&
      (preferred !== "terminal" || terminalReady || !chatReady)
        ? preferred
        : surfaces.includes("chat")
          ? "chat"
          : "terminal";
    const terminalFlags = terminalApprovalFlags[definition.id] ?? {};
    const chatApprovals = adapter?.capabilities.approvals === true;
    const approvalModesBySurface = {
      chat: ["own", ...(chatApprovals ? chatApprovalModes : [])],
      terminal: ["own", ...(Object.keys(terminalFlags) as ApprovalMode[])],
    } satisfies Record<AgentLaunchSurface, readonly AgentLaunchApprovalMode[]>;
    const configuredApprovalMode =
      override?.approvalMode ?? preferences.approvalMode;
    const approval = { configuredApprovalMode, chatApprovals, terminalFlags };
    const args = override?.args ?? definition.args ?? [];
    const terminalMode = effectiveApproval("terminal", approval);
    const terminalLaunchArgs = definition.id === "codex"
      ? codexTerminalArgs(args, codexApproval(terminalMode), process.platform === "win32" ? override?.windowsSandbox : undefined)
      : [
      ...(terminalMode === "own" ? [] : (terminalFlags[terminalMode] ?? [])),
      ...args,
    ];
    const windowsSandboxConfigurable =
      process.platform === "win32" && definition.id === "codex";
    return {
      catalog: {
        id: definition.id,
        name: definition.name,
        executable: command,
        defaultExecutable,
        args,
        ...(!definition.chatOnly ? { terminalLaunchArgs } : {}),
        ...(windowsSandboxConfigurable ? { windowsSandboxConfigurable } : {}),
        installed,
        ...(!installed && !definition.custom && !override?.executable &&
            this.connections.installer.supports(definition.id) ? { canInstall: true } : {}),
        enabled: override?.enabled !== false,
        surfaces,
        surface,
        approvalMode: effectiveApproval(surface, approval),
        approvalModes: approvalModesBySurface[surface],
        approvalModesBySurface,
        chatReady,
        ...(chatHarnessId ? { chatHarnessId } : {}),
        terminalReady,
        ...(terminalHarnessId ? { terminalHarnessId, terminalDefaultReady } : {}),
        ...((definition.terminalHandoff && terminalHarnessId) || (adapter?.id === "codex" && connection)
          ? { terminalHandoff: true } : {}),
        ...(terminalDefaultReady && adapter?.id === "codex"
          ? { terminalModelAdapterId: adapter.id }
          : {}),
        ...(adapter ? { adapterId: adapter.id } : {}),
        ...(definition.installUrl ? { installUrl: definition.installUrl } : {}),
        ...(definition.custom ? { custom: true } : {}),
      },
      terminalExecutable,
      terminalProvider,
      ...approval,
      ...(connection
        ? {
            selection: {
              profileId: connection.id,
              model: connection.models[0]!,
              reasoningEffort: "default",
            },
          }
        : {}),
    };
  }
}

function effectiveApproval(
  surface: AgentLaunchSurface,
  {
    configuredApprovalMode,
    chatApprovals,
    terminalFlags,
  }: Pick<
    LaunchItem,
    "configuredApprovalMode" | "chatApprovals" | "terminalFlags"
  >,
): AgentLaunchApprovalMode {
  const mode = configuredApprovalMode;
  if (mode === "own") return mode;
  return (surface === "chat" ? chatApprovals : Boolean(terminalFlags[mode]))
    ? mode
    : "own";
}
