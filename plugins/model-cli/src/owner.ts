import {
  MODEL_INFERENCE_CONTRACT,
  type ModelInferenceEvent,
  type ModelInferenceRequest,
} from "@yomni/contracts/model-inference";
import {
  modelInferenceRequestSchema,
  modelInferenceFailure,
  streamModelInference,
} from "@yomni/model-transport";
import { assertServiceCallPermissions, DiagnosticsClient } from "@yomni/plugin-sdk";
import { AGENT_RUNTIME_CONTRACT, diagnosticError, type AgentRunInvocation } from "@yomni/contracts";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type {
  PluginContext,
  ServiceCallContext,
  ServiceCallScope,
} from "@yomni/contracts/plugin";
import type {
  AgentToolExecutor,
  ApprovalMode,
  ToolContext,
  StartRunInput,
  ModelRequest,
  ModelProfile,
  ChatMessage,
  AgentConnection,
} from "@yomni/contracts";
import type { ModelConversationOption } from "@yomni/contracts/model-profiles";
import {
  MODEL_CLI_RUNTIME_CONTRACT,
  type ModelCliRunInput,
  type ModelCliEvent,
  type AgentConnectionInput,
} from "@yomni/contracts/model-cli";
import type { ImageCodecInspection } from "@yomni/contracts/image-codec";
import { AttachmentClient } from "@yomni/plugin-sdk/attachments";
import { attachCodexUserImages } from "./protocols/codex-user-attachments";
import { ConnectorsClient } from "@yomni/plugin-sdk/connectors";
import { AgentToolsClient } from "@yomni/plugin-sdk/agent-tools";
import { CodexSandboxSetup } from "./adapters/codex-sandbox-setup";
import { codexApproval } from "./adapters/codex-permissions";
import { ConnectionService } from "./connection-service";
import { ConnectionStore } from "./connection-store";
import { CliProcessScope } from "./transport/process-scope";
import { cliResetInput, cliUpgradeInput, connectionInput, discoveryInput, identifier, replacementCheckInput, runInput } from "./schemas";
import { apiHarnessProtocols, apiHarnessRuntimeId, type ApiHarnessId } from "./api-harness";
import type { ModelWorkerTransportLease } from "@yomni/contracts/model-background-transport";
import { HostToolGateway } from "./protocols/host-tool-gateway";
import { isRemotePath } from "@yomni/plugin-sdk/workspace-path";
import { withWorkspaceOperation } from "@yomni/plugin-sdk/workspace-services";
import { nativeWorkspaceKey } from "./native-workspace";
import { ConversationWorkspaceClient } from "@yomni/plugin-sdk/workspace-bindings";
import { conversationRecordsClient, recordMessages, restoreRecordMessages } from "@yomni/plugin-sdk/conversation-records";
import { codexAccountHome } from "./adapters/codex-launch-environment";
import { codexThreadKey } from "./codex-thread-ownership";
import { checkNativeHome, claudeHome, clineHome, grokHome, hermesHome, historyNativeHome, kimiHome, kiroHome, matchesNativeHome, systemCodexHome, xdgDataHome } from "./native-session-home";
import { piHarnessId } from "./pi/identity";
import { piStoragePath } from "./pi/storage";
import { preparePiHistoryAdoption } from "./pi/history-adoption";
import type { PiOwner } from "./pi/owner";
import { catchUpPiHistory } from "./pi/terminal-handoff";
import { piConversationDirectory, readPiChatBinding } from "./pi/session-file";
import type { HistoryRecord } from "./session-history";
import { readCursorHistory, type CursorOwner } from "./cursor-history";
import { cursorConfigDir } from "./protocols/cursor-acp";
import { claudeModelKey } from "./protocols/claude-reply-model";
import { readCodexHistory, repairCodexHistory } from "./protocols/codex-history-items";
import { historyChatWorkspace, matchesHistoryChatSource, type HistoryChatSource, type HistoryContext } from "./session-history-service";
import type { ResourceProcessEntry } from "@yomni/contracts/resource-usage";
import {
  CliAgentLaunchService,
  installAgentInput,
  launchCatalogInput,
  managedTerminalLaunchInput,
  resolveAgentLaunchInput,
  terminalLaunchTicketInput,
} from "./agent-launch";
import {
  prepareManagedTerminal,
  terminalProviderAvailable,
  type ManagedTerminalProvider,
} from "./managed-terminal";

interface Operation {
  readonly context: ServiceCallContext;
  readonly scope: ServiceCallScope;
  readonly mode: ApprovalMode;
  readonly profileId?: string;
  readonly revoke?: (reason: unknown) => void;
}
/** Constructs and owns the complete native connection/protocol/process graph in its activation. */
export class ModelCliOwner {
  private readonly active = new Map<string, Set<AbortController>>();
  private readonly calls = new Set<CliProcessScope>();
  private readonly installations = new Map<string, Promise<void>>();
  private readonly resourceRuns = new Map<CliProcessScope, ResourceProcessEntry>();
  private readonly logins = new Map<string, CliProcessScope>();
  private readonly operation = new AsyncLocalStorage<Operation>();
  private readonly store: ConnectionStore;
  private readonly launcher: CliAgentLaunchService;
  private readonly connections: ConnectionService;
  private publication: Promise<unknown> = Promise.resolve();
  private nextModelProbe = 0;
  private launchModelSync: Promise<void> = Promise.resolve();
  private discovery: Promise<void> | undefined;
  private managedTerminalExecutables: ReadonlyMap<string, string> = new Map();
  private discoveryTimer?: ReturnType<typeof setInterval>;
  private readonly discoveryListeners = new Set<(value: unknown) => void>();
  private readonly terminalProviders = new Map<string, ManagedTerminalProvider>();
  constructor(private readonly host: PluginContext, private readonly pi?: PiOwner) {
    this.store = new ConnectionStore(
      host.storagePath,
      () => this.operation.getStore()?.context.caller ?? host.pluginId,
    );
    this.connections = new ConnectionService(this.store, async (url) => {
      const shell = host.services?.shell;
      if (!shell)
        throw new Error(
          "Enable a platform shell provider to complete CLI sign-in",
        );
      await shell.call("openExternal", { url }, this.current().scope);
    });
    const workspaceContext = host.services?.workspaceContext;
    if (workspaceContext) this.connections.conversationWorkspace = (sessionId, projectId) =>
      new ConversationWorkspaceClient(workspaceContext).context({
        sessionId, ...(projectId ? { projectId } : {}),
      }, this.current().scope);
    this.connections.onLiveModelsChanged = () => {
      if (!this.host.signal.aborted) void this.publish().catch(() => {
        console.warn("Could not publish the updated CLI model list.");
      });
    };
    this.launcher = new CliAgentLaunchService(
      this.connections,
      (adapterId) =>
        Object.hasOwn(apiHarnessProtocols, adapterId)
          ? apiHarnessRuntimeId(host.pluginId, adapterId as ApiHarnessId)
          : undefined,
      (binding) => Boolean(this.localTerminalProvider(binding)) || terminalProviderAvailable(host, binding),
    );
    this.connections.approvalMode = () => this.current().mode;
    if (host.services?.diagnostics) {
      const diagnostics = new DiagnosticsClient(host.services.diagnostics);
      this.connections.diagnostic = (event, sessionId) => void diagnostics.record(event, sessionId);
    }
    this.connections.codexWindowsSandbox = () => this.launcher.codexWindowsSandbox();
    this.connections.codexSandbox = new CodexSandboxSetup(async (scope) => {
      const dialog = host.public?.({
        ...scope, sessionId: scope.sessionId ?? "", runId: "codex-windows-sandbox",
      })?.dialog;
      return dialog ? dialog.confirm({
        title: "Set up the Codex Windows sandbox",
        description: "Codex needs to configure the sandbox before it can work in Chat or Terminal. Windows may ask for administrator approval.",
        confirmText: "Set up sandbox",
      }) : false;
    });
    this.connections.terminalCodexApproval = async (context, mode) => codexApproval(
      mode === "own" && host.services?.approvals
        ? await new AgentToolsClient({ approvals: host.services.approvals }, context).approvalMode()
        : mode,
    );
    this.connections.approve = async (input, context, call) => {
      const approvals = host.services?.approvals;
      if (!approvals)
        throw new Error(
          "Enable an action approval provider before allowing CLI tools",
        );
      const actionContext: ToolContext = {
        signal: context.signal,
        sessionId: context.sessionId,
        runId: context.runId,
        ...(context.projectId ? { projectId: context.projectId } : {}),
        ...(context.workspacePath
          ? { workspacePath: context.workspacePath }
          : {}),
      };
      const operation = this.current();
      return new AgentToolsClient(
        { approvals },
        operation.scope,
      ).requestApproval(
        { ...(call ?? { id: randomUUID(), name: "cli.action" }), input },
        actionContext,
        { title: "CLI action", ...(operation.profileId ? { profileId: operation.profileId } : {}) },
      );
    };
    this.connections.image = async (id) => {
      const file = await this.attachments().get(id);
      if (!["image/png", "image/jpeg"].includes(file.mimeType))
        throw new Error("CLI supports PNG/JPEG images only");
      return {
        path: file.path,
        mimeType: file.mimeType,
        data: (await readFile(file.path)).toString("base64"),
      };
    };
    this.connections.file = async (id) => {
      const file = await this.attachments().get(id);
      if (
        ![
          "application/pdf",
          "text/plain",
          "text/markdown",
          "application/json",
        ].includes(file.mimeType)
      )
        throw new Error("Unsupported CLI file attachment");
      return {
        path: file.path,
        mimeType: file.mimeType,
        name: file.name,
        size: file.size,
      };
    };
    this.connections.mcpServers = async (context) => {
      const operation = this.current();
      const handle = host.services?.mcpConfigurations;
      if (!handle) return [];
      const snapshot = await new ConnectorsClient(
        { configurations: handle },
        operation.scope,
      ).snapshot(
        { projectId: context.projectId ?? null, sessionId: context.sessionId },
        context.signal,
      );
      const revoke = () =>
        operation.revoke?.(
          new Error("Connector configuration changed; start a new CLI run"),
        );
      snapshot.signal.addEventListener("abort", revoke, { once: true });
      context.signal.throwIfAborted();
      if (snapshot.signal.aborted) {
        revoke();
        throw new Error("Connector configuration lease ended");
      }
      return snapshot.configurations;
    };
    this.connections.inspectImage = async (bytes) => {
      const codec = host.services?.imageCodec;
      if (!codec)
        throw Object.assign(
          new Error("Enable a platform image decoder to import CLI images"),
          { code: "IMAGE_CODEC_UNAVAILABLE" },
        );
      const result = (await codec.call(
        "inspect",
        { bytes: new Uint8Array(bytes) },
        this.current().scope,
      )) as ImageCodecInspection;
      return !result.empty;
    };
  }
  private requireProcess(context: ServiceCallContext): void {
    const caller = context.callerAuthority;
    if (
      !caller ||
      !caller.available() ||
      caller.signal.aborted ||
      caller.readOnly ||
      !caller.grantedPermissions.includes("yomni.process.spawn") ||
      (caller.permissionBudget &&
        !caller.permissionBudget.includes("yomni.process.spawn"))
    )
      throw Object.assign(
        new Error(
          "Native CLI process execution requires the process permission",
        ),
        { code: "PERMISSION" },
      );
  }
  private current(): Operation {
    const value = this.operation.getStore();
    if (!value)
      throw new Error("CLI operation is outside its activation scope");
    value.context.signal.throwIfAborted();
    return value;
  }
  private attachments(): AttachmentClient {
    const scope = this.current().scope;
    const thisHost = this.host;
    return new AttachmentClient(
      {
        get catalog() {
          return thisHost.services?.content;
        },
      },
      scope,
    );
  }
  async publish(): Promise<void> {
    const next = this.publication.then(async () => {
      const native = await this.connections.profiles();
      await this.host.services!.registry!.call("publish", {
        id: "connections",
        kind: "cli",
        profiles: native,
        service: {
          id: `${this.host.pluginId}.runtime`,
          ...MODEL_CLI_RUNTIME_CONTRACT,
        },
        agentRuntime: {
          id: `${this.host.pluginId}.native-runtime`,
          ...AGENT_RUNTIME_CONTRACT,
        },
      });
      await this.host.services!.registry!.call("publish", {
        id: "subscriptions", kind: "account", profiles: await this.connections.subscriptionProfiles(native),
        service: { id: `${this.host.pluginId}.inference`, ...MODEL_INFERENCE_CONTRACT },
      });
    });
    this.publication = next.catch(() => undefined);
    await next;
  }
  startDiscovery(): void {
    const refresh = () => {
      void this.refreshDiscovery().catch((error) => {
        if (!this.host.signal.aborted)
          console.warn("Local CLI detection failed", error);
      });
    };
    refresh();
    this.discoveryTimer = setInterval(refresh, 15_000);
    this.discoveryTimer.unref();
  }
  onDiscoveryChanged(emit: (value: unknown) => void): () => void {
    this.discoveryListeners.add(emit);
    return () => this.discoveryListeners.delete(emit);
  }
  private notifyDiscoveryChanged() {
    if (!this.host.signal.aborted)
      for (const emit of this.discoveryListeners) emit({});
  }
  private syncLaunchModels(refresh: boolean, discover?: true | string) {
    const next = this.launchModelSync.then(async () => {
      const scope = new CliProcessScope(AbortSignal.any([this.host.signal, AbortSignal.timeout(25_000)]));
      this.calls.add(scope);
      try {
        const catalog = await this.launcher.catalog();
        if (await scope.run(() => this.connections.syncLaunchModels(catalog, refresh, discover))) await this.publish();
      } finally {
        this.calls.delete(scope);
        await scope.close();
      }
    });
    this.launchModelSync = next.catch(() => undefined);
    return next;
  }
  private refreshDiscovery(): Promise<void> {
    if (this.discovery) return this.discovery;
    this.discovery = (async () => {
      if (this.host.signal.aborted) return;
      const changed = await this.connections.refreshInstallations();
      const managed = await this.launcher.managedTerminalExecutables();
      const managedChanged = !isDeepStrictEqual(managed, this.managedTerminalExecutables);
      this.managedTerminalExecutables = managed;
      const refreshModels = Date.now() >= this.nextModelProbe;
      if (changed || managedChanged) this.notifyDiscoveryChanged();
      if (changed || managedChanged || refreshModels || this.connections.hasDueListing()) {
        if (refreshModels) this.nextModelProbe = Date.now() + 5 * 60_000;
        await this.syncLaunchModels(refreshModels);
      }
    })().finally(() => {
      this.discovery = undefined;
    });
    return this.discovery;
  }
  private async invoke<T>(
    context: ServiceCallContext,
    operation: () => Promise<T>,
    connectionId?: string,
  ): Promise<T> {
    const controller = new AbortController();
    let jobs = connectionId ? this.active.get(connectionId) : undefined;
    if (connectionId && !jobs)
      this.active.set(connectionId, (jobs = new Set()));
    jobs?.add(controller);
    const signal = AbortSignal.any([
      this.host.signal,
      context.signal,
      controller.signal,
      ...(context.ownerSignal ? [context.ownerSignal] : []),
      ...(context.authorizationSignal ? [context.authorizationSignal] : []),
    ]);
    const processScope = new CliProcessScope(signal);
    this.calls.add(processScope);
    const bound = { ...context, signal };
    const scope = {
      signal,
      ...(context.projectId ? { projectId: context.projectId } : {}),
      ...(context.sessionId ? { sessionId: context.sessionId } : {}),
    };
    try {
      return await processScope.run(() =>
        this.operation.run({ context: bound, scope, mode: "ask" }, operation),
      );
    } finally {
      controller.abort();
      jobs?.delete(controller);
      if (connectionId && !jobs?.size) this.active.delete(connectionId);
      try {
        await processScope.close();
      } finally {
        this.calls.delete(processScope);
      }
    }
  }
  private async endLogin(id: string): Promise<void> {
    await this.connections.cancelLogin(id);
    const scope = this.logins.get(id);
    if (scope) {
      await scope.close();
      if (this.logins.get(id) === scope) this.logins.delete(id);
    }
  }
  private async beginLogin(
    id: string,
    context: ServiceCallContext,
  ): Promise<void> {
    if (!context.ownerSignal)
      throw new Error("CLI sign-in requires a calling plugin activation");
    await this.endLogin(id);
    const cancelled = new AbortController();
    const signal = AbortSignal.any([
      this.host.signal,
      context.ownerSignal,
      ...(context.authorizationSignal ? [context.authorizationSignal] : []),
      cancelled.signal,
    ]);
    const processScope = new CliProcessScope(signal);
    const abort = () => cancelled.abort(context.signal.reason);
    context.signal.addEventListener("abort", abort, { once: true });
    this.calls.add(processScope);
    this.logins.set(id, processScope);
    const scope = {
      signal,
      ...(context.projectId ? { projectId: context.projectId } : {}),
      ...(context.sessionId ? { sessionId: context.sessionId } : {}),
    };
    try {
      context.signal.throwIfAborted();
      await processScope.run(() =>
        this.operation.run(
          { context: { ...context, signal }, scope, mode: "ask" },
          () => this.connections.login(id),
        ),
      );
      context.signal.throwIfAborted();
      // The start RPC ends after opening the browser. The login process belongs
      // to the caller activation until completion, cancellation or its timeout.
      void processScope
        .idle()
        .then(async () => {
          await processScope.close();
          this.calls.delete(processScope);
          if (this.logins.get(id) === processScope) this.logins.delete(id);
        })
        .catch(() => {});
    } catch (error) {
      await this.endLogin(id);
      this.calls.delete(processScope);
      throw error;
    } finally {
      context.signal.removeEventListener("abort", abort);
    }
  }
  private revoke(id: string): void {
    for (const value of this.active.get(id) ?? [])
      value.abort(new Error("The CLI connection is disabled or removed"));
  }
  async findManagedTerminalExecutable(id: string, signal: AbortSignal, use: "display" | "launch") {
    if (use === "display") {
      const executable = await this.launcher.displayExecutable(id, true);
      signal.throwIfAborted();
      return executable;
    }
    await this.refreshDiscovery();
    signal.throwIfAborted();
    return this.managedTerminalExecutables.get(id);
  }
  registerTerminalProvider(id: string, prepare: ManagedTerminalProvider) {
    this.terminalProviders.set(id, prepare);
  }
  private localTerminalProvider(binding?: import("@yomni/contracts/plugin").ServiceBinding) {
    return binding?.provider === this.host.pluginId
      ? this.terminalProviders.get(binding.service)
      : undefined;
  }
  prepareHistoryResume(
    resume: import("./session-history-resume").HistoryResume,
    projectId: string | undefined,
    sessionId?: string,
  ) {
    return this.launcher.prepareHistoryResume(resume, projectId, sessionId);
  }
  async prepareLinkedHistoryTerminal(record: HistoryRecord, projectId: string, sessionId: string, signal: AbortSignal) {
    const { recordsQuery: query, recordsWrite: write, workspaceContext } = this.host.services ?? {};
    if (!query || !write || !workspaceContext || !record.entry.cwd) return;
    const agentId = record.entry.agent;
    const scope = { projectId, sessionId, signal };
    const [chat, workspace, catalog] = await Promise.all([
      conversationRecordsClient({ query, write }).get({ id: sessionId }, scope),
      new ConversationWorkspaceClient(workspaceContext).context({ projectId, sessionId }, scope),
      this.launcher.catalog(),
    ]);
    const parsed = runInput.shape.selection.safeParse(chat?.preferences.modelSelection);
    if (!parsed.success || !workspace.path || relative(workspace.path, record.entry.cwd)) return;
    const { data: selection } = parsed;
    if (
        !catalog.agents.some((agent) => agent.id === agentId && agent.enabled && agent.terminalHandoff &&
          (selection.harness ? agent.terminalHarnessId === selection.harness : !!agent.terminalModelAdapterId))) return;
    signal.throwIfAborted();
    const launch = await this.launcher.resolve({ agentId, surface: "terminal", selection, continueConversation: true }, {
      projectId, sessionId, authorizeTerminal: () => signal.throwIfAborted(),
    });
    if (launch.surface === "terminal") return launch.ticket;
  }
  private historyChatConnections(connections: readonly AgentConnection[], includeDisabled = false) {
    const home = (override: string | undefined, fallback: string) =>
      override && isAbsolute(override) ? override : join(homedir(), fallback);
    return connections.flatMap((connection) => {
      if (!includeDisabled && (!connection.enabled || !connection.models.length)) return [];
      const agent = connection.adapterId;
      if (agent === "hermes") {
        try {
          return [{ connection, agent, root: hermesHome() }];
        } catch {
          // An unreadable active profile must not hide unrelated histories.
          return [];
        }
      }
      const root = agent === "codex" ?
        codexAccountHome(this.store.root, connection) ?? systemCodexHome() :
        agent === "claude" ? claudeHome() :
        agent === "cline" ? join(clineHome(), "data", "sessions") :
        agent === "opencode" ? join(xdgDataHome(), "opencode") :
        agent === "kimi" ? kimiHome() :
        agent === "kiro" ? join(kiroHome(), "sessions", "cli") :
        agent === "grok" ? join(grokHome(), "sessions") :
        agent === "copilot" ? home(process.env.COPILOT_HOME, ".copilot") :
        agent === "droid" ? join(home(process.env.FACTORY_HOME_OVERRIDE, ""), ".factory") :
        agent === "antigravity" ? join(homedir(), ".gemini", "antigravity-cli") :
        undefined;
      return root ? [{ connection, agent, root }] : [];
    });
  }
  private systemCodexHistorySource(connections: readonly AgentConnection[]) {
    if (connections.some(({ adapterId, authentication }) => adapterId === "codex" && authentication === "cli")) return;
    const executable = this.connections.findAgentExecutable("codex");
    if (executable) return { agent: "codex", root: systemCodexHome(), executable };
  }
  private async historyPiProfiles(signal: AbortSignal) {
    const profiles = await this.host.services?.modelProfiles?.call("list", {}, { signal })
      .catch(() => undefined) as readonly ModelProfile[] | undefined;
    return (profiles ?? []).filter((profile) => profile.enabled && profile.models.length &&
      profile.harnesses?.some((harness) => harness.id === piHarnessId));
  }
  async historyChatSources(signal: AbortSignal): Promise<readonly HistoryChatSource[] | undefined> {
    if (!this.host.services?.recordsQuery || !this.host.services.recordsWrite) return undefined;
    const [connections, piProfiles] = await Promise.all([this.store.list(), this.historyPiProfiles(signal)]);
    const sources = this.historyChatConnections(connections).map(({ agent, root }) => ({ agent, root }));
    const system = this.systemCodexHistorySource(connections);
    if (system) sources.push({ agent: system.agent, root: system.root });
    if (piProfiles.length) {
      sources.push({ agent: "pi", root: join(homedir(), ".pi", "agent") });
      const cliHome = process.env.PI_CODING_AGENT_DIR;
      if (cliHome && isAbsolute(cliHome)) sources.push({ agent: "pi", root: cliHome });
    }
    return sources;
  }
  async cursorHistory(signal: AbortSignal, projects: () => Promise<string[]>) {
    const { recordsQuery: query, recordsWrite: write } = this.host.services ?? {};
    if (!query || !write) return [];
    const profiles = new Set((await this.store.list()).filter(item => item.adapterId === "cursor").map(item => item.id));
    if (!profiles.size) return [];
    const records = conversationRecordsClient({query,write});
    const configDir = cursorConfigDir();
    const owners: CursorOwner[] = [];
    for (const projectId of new Set(await projects())) {
      signal.throwIfAborted();
      const scope = {projectId,signal};
      for (const row of await records.list({projectId},scope)) {
        signal.throwIfAborted();
        const profileId = row.preferences.modelSelection?.profileId;
        if (row.deletedAt || row.projectId !== projectId || typeof profileId !== "string" || !profiles.has(profileId)) continue;
        const binding = await this.store.loadConversationBinding(profileId,row.id,projectId);
        if (!binding?.nativeRoot || !matchesNativeHome(binding.nativeRoot, configDir)) continue;
        const current = await records.get({id:row.id},scope);
        if (!current || current.deletedAt || current.projectId !== projectId ||
            current.preferences.modelSelection?.profileId !== profileId) continue;
        const messages: HistoryRecord["messages"] = [];
        for (let i = current.messages.length - 1; i >= 0; i--) {
          const {role,content} = current.messages[i]!;
          if (role === "user" || (role === "assistant" && content.trim() && !messages.length))
            messages.unshift({role,text:content});
          if (role === "user") break;
        }
        owners.push({id:binding.threadId, configDir, messages, chat:{projectId,profileId,sessionId:row.id}});
      }
    }
    return readCursorHistory(owners,signal);
  }
  async findHistoryChat(record: HistoryRecord, projectId: string, signal: AbortSignal, adopting = false) {
    const { recordsQuery: query, recordsWrite: write } = this.host.services ?? {};
    if (!query || !write || record.parentId) return;
    if (record.ownedChat) {
      const {sessionId,profileId} = record.ownedChat;
      if (projectId !== record.ownedChat.projectId) return;
      const current = await conversationRecordsClient({query,write}).get({id:sessionId},{projectId,signal});
      if (!current || current.deletedAt || current.projectId !== projectId ||
          current.preferences.modelSelection?.profileId !== profileId) return;
      const profile = (await this.store.list()).find(row => row.id === profileId);
      if (profile?.adapterId !== record.entry.agent) return;
      const binding = await this.store.loadConversationBinding(profileId,sessionId,projectId);
      if (binding?.threadId === record.id && binding.nativeRoot && matchesNativeHome(binding.nativeRoot, cursorConfigDir()) &&
          !relative(join(binding.nativeRoot,"acp-sessions",record.id),record.root)) return sessionId;
      return;
    }
    const pi = record.entry.agent === "pi";
    const profileIds = new Set(pi ? [] : this.historyChatConnections(await this.store.list(), true)
      .filter((source) => matchesHistoryChatSource(record, source)).map(({ connection }) => connection.id));
    if (!pi && !profileIds.size) return;
    // On import only, check old links as well. The history key can change
    // after a move to the archive or a change of path/UUID casing.
    const checkDeleted = adopting && !pi;
    const candidates = await conversationRecordsClient({ query, write }).list(
      { projectId, ...(checkDeleted && { includeDeleted: true }) }, { projectId, signal },
    );
    if (pi) {
      const piChats = candidates.filter((item) => item.preferences.modelSelection?.harness === piHarnessId);
      if (!piChats.length) return;
      const [storage, path] = await Promise.all([piStoragePath(this.host.storagePath), realpath(record.path)]);
      for (const candidate of piChats) {
        signal.throwIfAborted();
        const binding = await readPiChatBinding(piConversationDirectory(storage, candidate.id));
        if (binding && !relative(binding.file, path)) return candidate.id;
      }
      return;
    }
    const nativeRoot = historyNativeHome(record);
    const threadKey = record.entry.agent === "codex" ? codexThreadKey : (id: string) => id;
    const key = threadKey(record.id);
    let match: string | undefined;
    let deleted = false;
    for (const candidate of candidates) {
      if (candidate.projectId !== projectId || (candidate.deletedAt && !checkDeleted)) continue;
      const profileId = candidate.preferences.modelSelection?.profileId;
      if (typeof profileId !== "string" || !profileIds.has(profileId)) continue;
      signal.throwIfAborted();
      const binding = await this.store.loadConversationBinding(profileId, candidate.id, projectId);
      if (!binding || threadKey(binding.threadId) !== key || !matchesNativeHome(binding.nativeRoot, nativeRoot)) continue;
      if (candidate.deletedAt) {
        // A legacy checkpoint without a pinned account cannot identify a
        // tombstone in a different home. The exact chat ID is checked below.
        if (!nativeRoot || binding.nativeRoot) deleted = true;
        continue;
      }
      if (match && match !== candidate.id)
        throw new Error("Several chats are linked to this session. Open the original chat instead.");
      match = candidate.id;
    }
    if (!match && deleted) throw new Error("This chat is no longer linked. Refresh session history.");
    return match;
  }
  private async restoreHistoryChat(record: HistoryRecord, id: string, projectId: string, signal: AbortSignal) {
    if (record.entry.agent === "pi" && this.pi) {
      // A stale or busy native file must not prevent opening the saved chat.
      try {
        await catchUpPiHistory(this.host, this.pi, { sessionId: id, projectId, signal }, record.path);
      } catch (error) {
        signal.throwIfAborted();
        this.host.signal.throwIfAborted();
        this.connections.diagnostic?.({
          operation: "cli.pi.history.catchup", level: "warn", ...diagnosticError(error),
        }, id);
      }
      return id;
    }
    const { recordsQuery: query, recordsWrite: write } = this.host.services ?? {};
    if (record.entry.agent !== "codex" || !query || !write) return id;
    let release: () => void;
    try { release = this.connections.acquireCodexConversation(id, projectId); }
    catch { return id; }
    try {
      const records = conversationRecordsClient({ query, write });
      const scope = { projectId, signal };
      const existing = await records.get({ id }, scope);
      if (!existing?.messages.some((message) => message.id === `${id}-0` || message.id.startsWith("codex-"))) return id;
      const profileId = existing.preferences.modelSelection?.profileId;
      const binding = typeof profileId === "string"
        ? await this.store.loadConversationBinding(profileId, id, projectId) : undefined;
      if (binding && (binding.pending || binding.historyHash)) return id;
      const history = await readCodexHistory(record.path, record.id, signal);
      const repaired = repairCodexHistory(id, restoreRecordMessages(existing.messages), history);
      if (repaired) await records.commit({ id, expectedRevision: existing.revision, messages: recordMessages(repaired) }, scope);
    } finally { release(); }
    return id;
  }
  async resumeBoundHistoryChat(record: HistoryRecord, projectId: string, signal: AbortSignal) {
    const id = await this.findHistoryChat(record, projectId, signal);
    if (id) return this.restoreHistoryChat(record, id, projectId, signal);
  }
  async openHistoryChat(record: HistoryRecord, resume: boolean, context: HistoryContext, modelId?: string) {
    const { projectId, signal } = context;
    const { recordsQuery: query, recordsWrite: write } = this.host.services ?? {};
    if (!query || !write || !projectId) throw new Error("Open a project before creating a chat");
    if (record.ownedChat) {
      const owner = resume && await this.findHistoryChat(record,projectId,signal);
      if (!owner) throw new Error("This chat is no longer linked. Refresh session history.");
      return owner;
    }
    const records = conversationRecordsClient({ query, write });
    const scope = { projectId, signal };
    const messages = record.messages.map<{ id: string; role: "user" | "assistant"; content: string; createdAt: string }>((message) => ({
      id: randomUUID(), role: message.role, content: message.text, createdAt: record.entry.updatedAt,
    }));
    const title = record.entry.title ?? record.entry.agent;
    if (!resume) {
      const selection = modelId ? await this.historyHandoffSelection(modelId, signal) : undefined;
      return (await records.create({
        projectId, title, initial: { messages, ...(selection ? { preferences: { modelSelection: selection } } : {}) },
      }, scope)).id;
    }
    const workspace = historyChatWorkspace(record, context);
    if (!workspace)
      throw new Error("Open the original workspace before resuming in chat");
    const codex = record.entry.agent === "codex";
    const boundChat = await this.findHistoryChat(record, projectId, signal, true);
    if (boundChat) return this.restoreHistoryChat(record, boundChat, projectId, signal);
    const pi = record.entry.agent === "pi";
    const connections = pi ? [] : await this.store.list();
    const profiles = pi ? await this.historyPiProfiles(signal) : this.historyChatConnections(connections)
      .filter((source) => matchesHistoryChatSource(record, source)).map(({ connection }) => connection);
    const preferred = record.entry.agent === "claude"
      ? claudeModelKey([...new Set(profiles.flatMap(profile => profile.models))], record.entry.model)
      : record.entry.model;
    let profile = profiles.find((item) => item.models.includes(preferred ?? "")) ?? profiles[0];
    if (!profile && codex && !record.parentId && messages.length) {
      const system = this.systemCodexHistorySource(connections);
      if (system && matchesHistoryChatSource(record, system)) {
        const model = record.entry.model ?? (await this.connections.harnessModels("codex", system.executable))?.[0]?.id;
        signal.throwIfAborted();
        if (model) {
          profile = await this.store.ensureSystemCodex(system.executable, model);
          await this.publish();
        }
      }
    }
    const model = profile?.models.find((item) => item === preferred) ?? profile?.models[0];
    if (!profile || !model || !messages.length)
      throw new Error("Open the original workspace and connect this agent before resuming in chat");
    const bind = async (id: string) => {
      if (workspace.worktree && workspace.resourceId && this.host.services?.workspaceContext)
        await new ConversationWorkspaceClient(this.host.services.workspaceContext).bind(projectId, id, {
          resourceId: workspace.resourceId, path: workspace.path,
        });
      return id;
    };
    const profileId = profile.id;
    const hash = createHash("sha256").update(JSON.stringify([projectId, record.entry.key])).digest("hex");
    const id = [hash.slice(0, 8), hash.slice(8, 12), "5" + hash.slice(13, 16),
      "8" + hash.slice(17, 20), hash.slice(20, 32)].join("-");
    const nativeRoot = historyNativeHome(record);
    const location = pi ? undefined : nativeWorkspaceKey(workspace.path, workspace.worktree ? "resource" : "project");
    const changed = () => new Error("This chat is no longer linked. Refresh session history.");
    const existing = async () => {
      // Include tombstones: the conversation store never reuses a deleted ID.
      const chat = await records.get({ id, includeDeleted: true }, scope);
      if (!chat) return false;
      if (chat.deletedAt || chat.projectId !== projectId || chat.id !== id) throw changed();
      const selection = chat.preferences.modelSelection;
      if (pi) {
        if (selection?.harness !== piHarnessId) throw changed();
      } else {
        const linked = selection?.profileId;
        if (typeof linked !== "string" || (linked !== profileId && !profiles.some(item => item.id === linked)))
          throw changed();
        const binding = await this.store.loadConversationBinding(linked, id, projectId);
        if (!binding || binding.threadId !== record.id ||
            (binding.nativeWorkspaceKey && binding.nativeWorkspaceKey !== location)) throw changed();
        checkNativeHome(binding.nativeRoot, nativeRoot);
      }
      return true;
    };
    const adopt = async () => {
      const history = codex ? await readCodexHistory(record.path, record.id, signal, true) : undefined;
      const snapshot: ChatMessage[] = [];
      for (const [turnId, turn] of history ?? []) {
        snapshot.push(...turn);
        if (turnId === record.lastTurnId) break;
      }
      if (!snapshot.some(({ role }) => role === "user")) snapshot.length = 0;
      if (!pi) {
        // A missing conversation is not proof that a newer native receipt
        // can be replaced. Only a previous, unstarted import can be retried.
        const before = await this.store.loadConversationBinding(profileId, id, projectId);
        if (before && (before.pending || before.runId || before.historyHash || !before.requireSameThread ||
            (before.nativeWorkspaceKey && before.nativeWorkspaceKey !== location) ||
            before.threadId !== record.id || !matchesNativeHome(before.nativeRoot, nativeRoot))) throw changed();
        signal.throwIfAborted();
        for (const [index, message] of messages.entries()) message.id = `${id}-${index}`;
        await this.store.saveConversationBinding(profileId, id, projectId, {
          ...(nativeRoot && { nativeRoot }),
          threadId: record.id,
          lastMessageId: snapshot.filter((message) => !message.runInterruption).at(-1)?.id ?? messages.at(-1)!.id,
          requireSameThread: true,
          ...(location && { nativeWorkspaceKey: location }),
          ...(record.lastTurnId ? { lastTurnId: record.lastTurnId } : {}),
        });
      }
      const imported = pi
        ? await preparePiHistoryAdoption(await piStoragePath(this.host.storagePath), id, record.path, workspace.path)
        : snapshot.length ? recordMessages(await attachCodexUserImages(snapshot, this.host, { ...scope, sessionId: id }, this.connections.diagnostic)) : messages;
      try {
        const name = pi ? "Pi" : this.connections.adapters().find(adapter => adapter.id === record.entry.agent)?.name
          ?? record.entry.agent;
        await records.create({
          id, projectId, title,
          initial: { messages: imported, preferences: {
            modelSelection: { profileId, model, reasoningEffort: "default", ...(pi ? { harness: piHarnessId } : {}) },
            presentation: { lastAgent: { name, startedAt: record.entry.updatedAt } },
          } },
        }, scope);
      } catch (error) {
        if (!await existing()) throw error;
      }
    };
    // The first native checkpoint and the conversation receipt are separate
    // stores. Competing importers and new turns must not interleave them.
    const release = pi ? undefined : this.connections.acquireLocalConversation(id, projectId);
    let reopen: boolean;
    try {
      reopen = await existing();
      signal.throwIfAborted();
      if (!reopen) await adopt();
    } finally { release?.(); }
    return bind(reopen ? await this.restoreHistoryChat(record, id, projectId, signal) : id);
  }
  private async historyHandoffSelection(id: string, signal: AbortSignal) {
    const options = await this.host.services?.modelProfiles?.call("conversationOptions", {}, { signal }) as
      readonly ModelConversationOption[] | undefined;
    const selected = options?.find((option) => option.id === id);
    const separator = id.indexOf("::");
    if (!selected || separator < 1 || separator + 2 === id.length)
      throw new Error("The selected chat model is unavailable.");
    return { profileId: id.slice(0, separator), model: id.slice(separator + 2), reasoningEffort: selected.defaultEffort };
  }
  terminalLaunch(raw: unknown, context: ServiceCallContext) {
    this.requireProcess(context);
    const input = managedTerminalLaunchInput.parse(raw);
    const lifetime = context.ownerSignal && AbortSignal.any([
      input.lifetime,
      this.host.signal,
      context.ownerSignal,
      ...(context.authorizationSignal ? [context.authorizationSignal] : []),
    ]);
    return this.launcher.redeem(
      input.ticket,
      context.projectId,
      async (target, selection) => {
        assertServiceCallPermissions(context, [
          "yomni.models.use",
          "yomni.models.generate",
        ]);
        if (!lifetime)
          throw new Error("Managed model launches require a terminal plugin");
        lifetime.throwIfAborted();
        return prepareManagedTerminal(
          this.host, this.connections, target, selection, context, lifetime,
          this.localTerminalProvider(target.provider),
        );
      },
      context.sessionId,
      context,
      (sessionId, name) => this.recordTerminalAgent(sessionId, name, context.projectId, context.authorizationSignal),
      lifetime,
    );
  }
  private async recordTerminalAgent(sessionId: string, name: string, projectId?: string, authorization?: AbortSignal) {
    const { recordsQuery: query, recordsWrite: write } = this.host.services ?? {};
    if (!query || !write) return;
    const records = conversationRecordsClient({ query, write });
    const signal = authorization ? AbortSignal.any([authorization, this.host.signal]) : this.host.signal;
    const scope = { sessionId, ...(projectId ? { projectId } : {}), signal };
    const startedAt = new Date().toISOString();
    for (let attempt = 0; attempt < 3; attempt++) {
      const record = await records.getSummary?.({ id: sessionId }, scope);
      if (!record || record.projectId !== projectId) return;
      const existing = record.preferences.presentation?.lastAgent;
      if (existing && typeof existing === "object" && "startedAt" in existing &&
        typeof existing.startedAt === "string" && existing.startedAt > startedAt) return;
      try {
        await records.commit({
          id: sessionId,
          expectedRevision: record.revision,
          patch: { preferences: {
            ...record.preferences,
            presentation: { ...record.preferences.presentation, lastAgent: { name, startedAt } },
          } },
        }, scope);
        return;
      } catch (error) {
        if (attempt === 2 || typeof error !== "object" || !error ||
          !("code" in error) || error.code !== "CONFLICT") throw error;
      }
    }
  }
  catalog(
    method: string,
    raw: unknown,
    context: ServiceCallContext,
  ): Promise<unknown> {
    if (["discover", "modelOptions", "checkVersion", "resolveTerminalLaunch"].includes(method))
      this.requireProcess(context);
    return this.invoke(context, async () => {
      if (method === "adapters") return this.connections.adapters();
      if (method === "launchCatalog") {
        const { refresh } = launchCatalogInput.parse(raw);
        if (refresh) {
          this.requireProcess(context);
          await this.refreshDiscovery();
          await this.syncLaunchModels(true, true);
        }
        return this.launcher.catalog(!refresh);
      }
      if (method === "canReplaceInput") {
        const { profileId, retainedMessageIds } = replacementCheckInput.parse(raw);
        const session = identifier.parse(context.sessionId);
        // Imported sessions and terminal handoffs pin a local chat checkpoint.
        // Removing it would make the next native turn impossible to resume.
        const binding = await this.store.loadConversationBinding(profileId, session, context.projectId);
        return !binding?.requireSameThread ||
          (!binding.pending && retainedMessageIds.includes(binding.lastMessageId));
      }
      if (method === "resolveLaunch")
        return this.launcher.resolve(resolveAgentLaunchInput.parse(raw), {
          projectId: context.projectId,
          sessionId: context.sessionId,
          authorizeTerminal: () => this.requireProcess(context),
          prepareCodexSandbox: (executable, home) =>
            this.connections.prepareStandaloneCodexSandbox(executable, home, context).then(() => {}),
        });
      if (method === "resolveTerminalLaunch")
        return this.launcher.redeem(terminalLaunchTicketInput.parse(raw).ticket, context.projectId, undefined, context.sessionId, context);
      if (method === "discover") {
        const input = discoveryInput.parse(raw);
        await this.refreshDiscovery();
        return this.connections.discover(input);
      }
      if (method === "list") return this.store.list();
      if (method === "profiles") return this.connections.profiles();
      const { id, model } = raw as { id: string; model: string };
      identifier.parse(id);
      if (method === "checkVersion")
        return this.connections.checkVersion(id, this.current().context.signal);
      const { scope } = this.current();
      const { projectId, sessionId, signal } = scope;
      let workspace: string | undefined;
      if (projectId || sessionId) {
        const service = this.host.services?.workspaceContext;
        if (!service) throw new Error("SSH_CLI_WORKSPACE_UNAVAILABLE");
        const binding = await new ConversationWorkspaceClient(service).context({
          ...(projectId ? { projectId } : {}),
          ...(sessionId ? { sessionId } : {}),
        }, scope);
        workspace = binding.path;
        if (projectId && !workspace) throw new Error("SSH_CLI_WORKSPACE_UNAVAILABLE");
      }
      const result = await withWorkspaceOperation(
        this.host,
        { ...scope, signal: signal ?? context.signal },
        () => this.connections.modelOptions(id, model, workspace),
      );
      if (!isRemotePath(workspace)) await this.publish();
      return result;
    });
  }
  taskList(context: ServiceCallContext) {
    return this.invoke(context, () => this.connections.taskConnections());
  }
  task(raw: unknown, context: ServiceCallContext) {
    assertServiceCallPermissions(context, [
      "yomni.models.generate",
      "yomni.process.spawn",
    ]);
    const value =
      raw as import("@yomni/contracts/model-cli").ModelConnectionTaskRequest;
    if (
      !value ||
      typeof value !== "object" ||
      !value.input ||
      !value.context ||
      value.context.sessionId !== context.sessionId ||
      value.context.projectId !== context.projectId ||
      typeof value.context.runId !== "string"
    )
      throw new Error("Image task does not match its calling scope");
    identifier.parse(value.input.connectionId);
    if (
      value.input.references?.some(
        (reference) =>
          !(reference.bytes instanceof Uint8Array) ||
          reference.bytes.byteLength > 25 * 1024 * 1024,
      )
    )
      throw new Error("IMAGE_REFERENCE_INVALID");
    const input = {
      ...value.input,
      ...(value.input.references
        ? {
            references: value.input.references.map((reference) => ({
              bytes: new Uint8Array(reference.bytes),
            })),
          }
        : {}),
    };
    return this.invoke(
      context,
      () =>
        this.connections.runTask(input, {
          ...value.context,
          signal: this.current().context.signal,
        }),
      input.connectionId,
    );
  }
  private async installAgent(raw: unknown, context: ServiceCallContext) {
    const { agentId, locale } = installAgentInput.parse(raw);
    await this.refreshDiscovery();
    const agent = (await this.launcher.catalog()).agents.find((item) => item.id === agentId);
    context.signal.throwIfAborted();
    this.requireProcess(context);
    if (!agent?.enabled || (!agent.installed && !agent.canInstall))
      throw new Error("This agent does not support automatic installation");

    let installation = this.installations.get(agentId);
    if (!installation && !agent.installed) {
      if (!this.host.tasks) throw new Error("Background tasks are unavailable");
      const zh = locale?.toLowerCase().startsWith("zh");
      const name = agent.name.replace(/\s+CLI$/i, "");
      const task = this.host.tasks.start({
        title: zh ? `安装 ${name}` : `Install ${name}`,
        scope: "plugin",
        ...(context.callerAuthority ? { signal: context.callerAuthority.signal } : {}),
        run: async ({ signal, update }) => {
          const processes = new CliProcessScope(signal);
          this.calls.add(processes);
          try {
            const version = await processes.run(() => this.connections.installAgent(
              agentId, agent.defaultExecutable, signal, (phase) => update({
                completed: 0,
                message: phase === "verifying"
                  ? (zh ? "正在验证 CLI" : "Verifying the CLI")
                  : (zh ? "正在下载和安装" : "Downloading and installing"),
              }),
            ));
            await this.refreshDiscovery();
            this.notifyDiscoveryChanged();
            return { name, version };
          } finally {
            try {
              await processes.close();
            } finally {
              this.calls.delete(processes);
            }
          }
        },
      });
      installation = task.result().then(() => undefined)
        .finally(() => this.installations.delete(agentId));
      this.installations.set(agentId, installation);
    }
    await installation;
    await this.syncLaunchModels(true, agentId);
    return this.launcher.catalog();
  }

  mutate(
    method: string,
    raw: unknown,
    context: ServiceCallContext,
  ): Promise<unknown> {
    if (["login", "inspect", "logout", "redeemResetCredit", "upgrade", "installAgent"].includes(method))
      this.requireProcess(context);
    if (method === "installAgent") return this.installAgent(raw, context);
    if (method === "login")
      return this.beginLogin(
        identifier.parse((raw as { id: string }).id),
        context,
      );
    if (method === "redeemResetCredit") {
      const { id, token } = cliResetInput.parse(raw);
      return this.invoke(context, () => this.connections.redeemResetCredit(id, token), id);
    }
    if (method === "upgrade") {
      const { id, ...expected } = cliUpgradeInput.parse(raw);
      return this.invoke(context, () =>
        this.connections.upgrade(id, expected, this.current().context.signal), id);
    }
    return this.invoke(context, async () => {
      if (method === "saveLaunchPreferences") {
        this.requireProcess(context);
        await this.launcher.save(raw);
        await this.syncLaunchModels(true);
        this.notifyDiscoveryChanged();
        return this.launcher.catalog();
      }
      if (method === "save") {
        const input = connectionInput.parse(raw) as AgentConnectionInput;
        const result = await this.connections.save(input);
        this.revoke(`subscription:${result.id}`);
        if (!result.enabled) {
          this.revoke(result.id);
          await this.endLogin(result.id);
        }
        await this.publish();
        return result;
      }
      const id = identifier.parse((raw as { id: string }).id);
      if (method === "cancelLogin") return this.endLogin(id);
      if (method === "remove" || method === "logout") this.revoke(`subscription:${id}`);
      if (method === "remove") {
        this.revoke(id);
        await this.endLogin(id);
        await this.connections.invalidateAccount(id);
        await this.store.remove(id);
        await this.publish();
        return;
      }
      if (method === "inspect") {
        const result = await this.connections.inspect(id);
        await this.publish();
        return result;
      }
      if (method === "logout") {
        this.revoke(id);
        await this.endLogin(id);
        await this.connections.logout(id);
      } else throw new Error("Unknown CLI operation");
      await this.publish();
    });
  }
  async *inference(
    raw: unknown,
    context: ServiceCallContext,
  ): AsyncIterable<ModelInferenceEvent> {
    assertServiceCallPermissions(context, ["yomni.models.generate"]);
    const input = modelInferenceRequestSchema.parse(
      raw,
    ) as ModelInferenceRequest;
    const controller = new AbortController();
    const signal = AbortSignal.any([
      this.host.signal,
      context.signal,
      controller.signal,
      ...(context.ownerSignal ? [context.ownerSignal] : []),
      ...(context.authorizationSignal ? [context.authorizationSignal] : []),
    ]);
    const processScope = new CliProcessScope(signal);
    this.calls.add(processScope);
    let active = this.active.get(input.profileId);
    if (!active) this.active.set(input.profileId, (active = new Set()));
    active.add(controller);
    const operation: Operation = {
      context: { ...context, signal },
      scope: { signal },
      mode: "ask",
    };
    const within = <T>(callback: () => T) =>
      processScope.run(() => this.operation.run(operation, callback));
    let iterator: AsyncIterator<ModelInferenceEvent> | undefined;
    try {
      const adapter = await within(() =>
        this.connections.subscriptionAdapter(
          input.profileId,
          input.model,
          input.reasoningEffort,
        ),
      );
      iterator = streamModelInference(adapter, input, signal)[
        Symbol.asyncIterator
      ]();
      while (true) {
        const next = await within(() => iterator!.next());
        signal.throwIfAborted();
        if (next.done) break;
        yield next.value;
      }
    } catch (error) {
      signal.throwIfAborted();
      yield { type: "error", error: modelInferenceFailure(error) };
    } finally {
      controller.abort();
      try {
        await iterator?.return?.();
      } finally {
        await processScope.close();
        this.calls.delete(processScope);
        active.delete(controller);
        if (!active.size) this.active.delete(input.profileId);
      }
    }
  }
  async *run(
    raw: unknown,
    context: ServiceCallContext,
  ): AsyncIterable<ModelCliEvent> {
    assertServiceCallPermissions(context, [
      "yomni.models.generate",
      "yomni.process.spawn",
    ]);
    const input = runInput.parse(raw) as unknown as ModelCliRunInput;
    yield* this.runSelected(input, context);
  }
  harnessExecutable(adapter: ApiHarnessId, use: "display" | "launch" = "launch") {
    return use === "display"
      ? this.launcher.displayExecutable(adapter)
      : this.launcher.harnessExecutable(adapter);
  }
  async *runNative({ dependencies, request }: AgentRunInvocation, context: ServiceCallContext) {
    const connection = dependencies.nativeConnection;
    if (
      !connection ||
      !dependencies.nativeProcessAllowed ||
      !dependencies.externalToolsAllowed
    )
      throw new Error("This run does not permit native CLI tools");
    const profileId = identifier.parse(connection.selection.profileId);
    if (request.sessionId !== context.sessionId || request.projectId !== context.projectId)
      throw new Error("CLI request does not match its calling scope");
    const { adapterId } = await this.store.get(profileId);
    const executor = dependencies.executor;
    const supportsHandoff = adapterId === "codex" || adapterId === "claude";
    yield* this.runSelected(
      { ...connection, profileId, request },
      { ...context, signal: AbortSignal.any([context.signal, request.signal]) },
      undefined,
      executor
        ? { executor, maxResultTokens: dependencies.context?.maxToolResultTokens, questionsOnly: !supportsHandoff }
        : undefined,
      supportsHandoff ? (dependencies.context?.inputBudget ?? 48_000) : undefined,
    );
  }
  harnessModels(adapter: ApiHarnessId, executable: string) {
    return this.connections.harnessModels(adapter, executable);
  }
  async *runSelected(
    input: ModelCliRunInput,
    context: ServiceCallContext,
    api?: {
      adapter: ApiHarnessId;
      executable: string;
      lease: ModelWorkerTransportLease;
      endpointIdentity: string;
      compatibility?: boolean;
      subscription?: boolean;
      history?: import("./protocols/handoff-files").HandoffFiles;
    },
    tools?: { executor: AgentToolExecutor; maxResultTokens: number | undefined; questionsOnly?: boolean },
    historyInputBudget?: number,
  ): AsyncIterable<ModelCliEvent> {
    if (
      input.profileId !== input.selection.profileId ||
      input.request.sessionId !== context.sessionId ||
      input.request.projectId !== context.projectId
    )
      throw new Error("CLI request does not match its calling scope");
    const controller = new AbortController();
    const signal = AbortSignal.any([
      this.host.signal,
      context.signal,
      controller.signal,
      ...(context.ownerSignal ? [context.ownerSignal] : []),
      ...(context.authorizationSignal ? [context.authorizationSignal] : []),
    ]);
    const processScope = new CliProcessScope(signal);
    this.calls.add(processScope);
    let active = this.active.get(input.profileId);
    const workspacePath = input.request.workspacePath;
    this.resourceRuns.set(processScope, {
      id: randomUUID(),
      kind: "agent",
      owner: this.host.pluginId,
      ...(context.projectId && context.projectId !== "independent"
        ? { projectId: context.projectId }
        : {}),
      sessionId: input.request.sessionId,
      ...(workspacePath ? { workspacePath } : {}),
      ...(isRemotePath(workspacePath) ? { remote: true } : {}),
    });
    if (!active) this.active.set(input.profileId, (active = new Set()));
    active.add(controller);
    const scope = {
      signal,
      ...(context.projectId ? { projectId: context.projectId } : {}),
      sessionId: input.request.sessionId,
    };
    let iterator: AsyncIterator<ModelCliEvent> | undefined;
    let gateway: HostToolGateway | undefined;
    try {
      const mode = this.host.services?.approvals
        ? await new AgentToolsClient(
            { approvals: this.host.services.approvals },
            scope,
          ).approvalMode({ runId: input.request.runId, profileId: input.profileId })
        : "ask";
      const operation: Operation = {
        context: { ...context, signal },
        scope,
        mode,
        profileId: input.profileId,
        revoke: (reason) => controller.abort(reason),
      };
      const within = <T>(callback: () => T) =>
        processScope.run(() =>
          this.operation.run(operation, () =>
            withWorkspaceOperation(this.host, scope, callback),
          ),
        );
      const start = {
        ...input.request,
        content: "",
        projectId: input.request.projectId ?? "",
        selection: input.selection,
        ...(input.executionMode ? { executionMode: input.executionMode } : {}),
      } as StartRunInput;
      const request = { ...input.request, signal } as ModelRequest;
      if (tools && !isRemotePath(request.workspacePath))
        gateway = new HostToolGateway(request, tools.executor, tools.maxResultTokens,
          id => within(() => this.attachments().image(id)));
      const ask = within(() => gateway?.questionHandler());
      // ACP only receives the form handler. No MCP server or other host tools are exposed.
      const endpoint = tools?.questionsOnly ? undefined : await gateway?.open();
      const runtime = await within(() =>
        api
          ? this.connections.apiRuntime(
              api.adapter,
              api.executable,
              api.lease,
              start,
              api.endpointIdentity,
              api.history,
              api.compatibility,
              api.subscription,
              endpoint,
              ask,
            )
          : this.connections.runtime(
              input.profileId, start, endpoint, historyInputBudget, ask,
            ),
      );
      iterator = runtime.run(request)[Symbol.asyncIterator]();
      const nextEvent = () => within(() => iterator!.next());
      if (gateway) {
        yield* gateway.merge(nextEvent);
        return;
      }
      while (true) {
        const next = await nextEvent();
        signal.throwIfAborted();
        if (next.done) break;
        yield next.value;
      }
    } finally {
      controller.abort();
      this.resourceRuns.delete(processScope);
      gateway?.close();
      try {
        await iterator?.return?.();
      } finally {
        await processScope.close();
        this.calls.delete(processScope);
        active.delete(controller);
        if (!active.size) this.active.delete(input.profileId);
      }
    }
  }
  resourceProcesses(): readonly ResourceProcessEntry[] {
    return [...this.resourceRuns].flatMap(([scope, entry]) => {
      if (scope.signal.aborted) return [];
      if (entry.remote) return [entry];
      const pids = scope.localPids();
      return pids.length ? [{ ...entry, pids }] : [];
    });
  }
  async close(): Promise<void> {
    clearInterval(this.discoveryTimer);
    await this.discovery?.catch(() => undefined);
    await this.launchModelSync;
    this.discoveryListeners.clear();
    for (const items of this.active.values())
      for (const value of items) value.abort();
    this.connections.close();
    await Promise.all([...this.calls].map((scope) => scope.close()));
    await this.store.flush();
  }
}
