import { createHash, randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { writeJson } from "./atomic-json";
import { runConnectionTask } from "./connection-task-runner";
import { resolveCliModelVariant } from "@yomni/model-catalog";
import { isRemotePath } from "@yomni/plugin-sdk/workspace-path";
import { releaseRemoteAttachments } from "./protocols/local-attachments";
import type {
  AgentConnectionInput,
  AgentConnection,
  AgentLaunchCatalog,
  AgentRuntime,
  CliDiscoveryInput,
  CliInstallation,
  ConnectionInspection,
  ModelProfile,
  StartRunInput,
  ToolContext,
} from "@yomni/contracts";
import type { RuntimePorts, ConnectionAdapter, ThreadBinding } from "./adapter";
import type { ConversationWorkspaceContext } from "@yomni/plugin-sdk/workspace-bindings";
import { matchesNativeWorkspace, workspaceChanged } from "./native-workspace";
import { ConnectionStore } from "./connection-store";
import { cliRunFailure } from "./cli-run-failure";
import { ListingChanged } from "./model-listings";
import { codexBusy, CodexThreadOwners } from "./codex-thread-ownership";
import { acquireCliOwner, NativeThreadOwners } from "./cli-ownership";
import { discoverClis, discoveryEnvironment, findCli, withCliVersion } from "./discovery";
import { createAdapters } from "./adapters/registry";
import type { ApiCliRoute, ApiHarnessId } from "./api-harness";
import type { ModelWorkerTransportLease } from "@yomni/contracts/model-background-transport";
import { isDeepStrictEqual } from "node:util";
import { prepareRemoteCli } from "./transport/remote-cli";
import { currentCliProcessScope } from "./transport/process-scope";
import { CliMaintenance } from "./cli-maintenance";
import { AgentInstallation, type AgentInstallPhase } from "./agent-installation";
import { indexToolchain, type ToolchainIndex } from "./transport/toolchain-dirs";
import { agentModelCatalogInputStamp, resolveLaunch, resolveLaunchCandidates } from "./transport/launch";
import { CodexRpc } from "./adapters/codex-rpc";
import type { CodexSandboxSetup } from "./adapters/codex-sandbox-setup";
import { codexApproval } from "./adapters/codex-permissions";
import type { ServiceCallContext } from "@yomni/contracts/plugin";

const cliBusy = () => new Error("Wait for the active CLI turn to finish, then send again.");

export class ConnectionService {
  onLiveModelsChanged?: () => void;
  diagnostic?: RuntimePorts["diagnostic"];
  conversationWorkspace?: (session: string, project?: string) => Promise<ConversationWorkspaceContext>;
  approvalMode: () => import("@yomni/contracts").ApprovalMode = () => "ask";
  codexSandbox?: CodexSandboxSetup;
  codexWindowsSandbox: NonNullable<RuntimePorts["codexWindowsSandbox"]> = async () => undefined;
  terminalCodexApproval = async (_context: ServiceCallContext, mode: import("@yomni/contracts/model-cli").AgentLaunchApprovalMode) =>
    codexApproval(mode);
  private readonly registry = new Map<string, ConnectionAdapter>();
  private readonly maintenance = new CliMaintenance();
  private installations: readonly CliInstallation[] = [];
  private discoveryEnv = process.env;
  readonly installer: AgentInstallation;
  image: RuntimePorts["image"];
  file: RuntimePorts["file"];
  mcpServers: RuntimePorts["mcpServers"];
  inspectImage: RuntimePorts["inspectImage"];
  approve: RuntimePorts["approve"] = async () => false;
  constructor(
    readonly store: ConnectionStore,
    openUrl: (url: string) => Promise<void>,
    adapters?: readonly ConnectionAdapter[],
  ) {
    this.installer = new AgentInstallation(store.root);
    this.codexThreads = new CodexThreadOwners(store.root);
    store.visibleModels = (row) => this.registry.get(row.adapterId)?.listings?.models(row);
    for (const adapter of adapters ?? createAdapters(store.root, openUrl))
      this.register(adapter);
  }
  async refreshInstallations(): Promise<boolean> {
    const env = this.installer.discoveryEnvironment(await discoveryEnvironment());
    const next = discoverClis(this.adapters(), env, await indexToolchain(env));
    this.discoveryEnv = env;
    if (isDeepStrictEqual(next, this.installations)) return false;
    this.installations = next;
    return true;
  }
  async discover(input: CliDiscoveryInput) {
    const items = input.adapterId
      ? [input.executable
          ? findCli(input.adapterId, input.executable, this.discoveryEnv)
          : this.installations.find((item) => item.adapterId === input.adapterId) ??
            { adapterId: input.adapterId }]
      : this.installations;
    if (input.version === false) return items;
    const results: CliInstallation[] = [];
    for (let index = 0; index < items.length; index += 2)
      results.push(...await Promise.all(items.slice(index, index + 2).map(
        (item) => withCliVersion(item, this.discoveryEnv),
      )));
    return results;
  }
  register(adapter: ConnectionAdapter) {
    if (this.registry.has(adapter.descriptor.id))
      throw new Error("Duplicate connection adapter");
    this.registry.set(adapter.descriptor.id, adapter);
    if (adapter.listings) adapter.listings.onLiveChange = () => this.onLiveModelsChanged?.();
  }
  adapters() {
    return [...this.registry.values()].map((a) => a.descriptor);
  }
  async catalogProbe() {
    const env = this.discoveryEnv;
    const index = await indexToolchain(env);
    return (command: string, adapterId: string) => this.findAgentExecutable(
      command, adapterId, undefined, env === this.discoveryEnv ? index : undefined,
    );
  }
  findAgentExecutable(
    command: string, adapterId = "", onFailure?: (issue: NonNullable<CliInstallation["launchIssue"]>) => void,
    index?: ToolchainIndex,
  ): string | undefined {
    const result = findCli(adapterId, command, this.discoveryEnv, index);
    if (result.launchIssue) onFailure?.(result.launchIssue);
    return result.executable;
  }
  installAgent(
    id: string,
    executable: string,
    signal: AbortSignal,
    report: (phase: AgentInstallPhase) => void,
  ) {
    return this.installer.install(id, executable, this.discoveryEnv, signal, report);
  }
  resolveAgentExecutable(executable: string) {
    const launch = resolveLaunch(executable, this.discoveryEnv);
    if (!launch.args.length) return { executable: launch.executable, args: launch.args };
    const modules = launch.nodePath ? { NODE_PATH: launch.nodePath } : {};
    if (process.platform === "win32" && process.versions.electron) {
      // Electron's Windows executable has no console stdio in Node mode.
      const node = launch.executable === process.execPath
        ? resolveLaunchCandidates("node.exe", this.discoveryEnv)[0]
        : launch.executable;
      if (!node) throw new Error("Node.js is required to run this command in a Windows terminal");
      return { executable: node, args: launch.args, ...(launch.nodePath && { env: modules }) };
    }
    return {
      executable: launch.executable,
      args: launch.args,
      env: { ELECTRON_RUN_AS_NODE: "1", ...modules },
    };
  }
  private adapter(id: string) {
    const adapter = this.registry.get(id);
    if (!adapter) throw new Error("Unsupported connection adapter");
    return adapter;
  }
  harnessModels(adapter: ApiHarnessId, executable: string) {
    return this.adapter(adapter).harnessModels?.(executable);
  }
  async save(input: AgentConnectionInput) {
    const { capabilities } = this.adapter(input.adapterId).descriptor;
    if (input.authentication === "isolated-cli" && !capabilities.isolatedLogin)
      throw new Error("This CLI manages its own account");
    const saved = await this.store.save(input);
    this.adapter(input.adapterId).listings?.forget(saved.id);
    return saved;
  }
  hasDueListing() {
    return [...this.registry.values()].some(adapter => adapter.listings?.hasDueListing());
  }
  private launchStamp(executable: string) {
    return isAbsolute(executable)
      ? agentModelCatalogInputStamp({ command: executable, env: this.discoveryEnv })
      : undefined;
  }
  async syncLaunchModels(catalog: AgentLaunchCatalog, refresh: boolean, discover?: true | string) {
    const rows = await this.store.list(false);
    let changed = false;
    for (const agent of catalog.agents) {
      if (!agent.adapterId || agent.custom) continue;
      const adapter = this.adapter(agent.adapterId);
      const requested = discover === true || discover === agent.id;
      if (requested) adapter.refreshHarnessModels?.();
      if (!adapter.descriptor.capabilities.modelDiscovery) continue;
      const configured = !!catalog.preferences.overrides[agent.id] ||
        catalog.preferences.defaultAgentId === agent.id || requested;
      let launchIssue: CliInstallation["launchIssue"];
      const command = this.findAgentExecutable(agent.executable, agent.adapterId, issue => { launchIssue = issue; });
      const native = rows.filter(row => row.adapterId === agent.adapterId);
      const managed = native.find(row => row.launchManaged);
      const manual = native.find(row => !row.launchManaged && row.authentication === "cli" &&
        command && this.findAgentExecutable(row.executable, agent.adapterId) === command);
      const targets = native.filter(row => !row.launchManaged && row.enabled && (
        (row === manual && (refresh || adapter.listings?.due(row))) ||
        (adapter.subscription && (refresh || row.inspection?.account.subscription === undefined))
      ));
      if (managed || (configured && agent.enabled && command && !manual)) {
        const executable = command ?? agent.executable;
        if (!managed || refresh || managed.executable !== executable ||
            !command && (managed.models.length || managed.inspection && managed.inspection.launchIssue !== launchIssue) ||
            command && (!managed.inspection?.connected || adapter.listings?.due(managed)))
          targets.push({ id: managed?.id ?? randomUUID(), name: agent.name,
            adapterId: agent.adapterId, executable, authentication: "cli",
            enabled: true, models: managed?.models ?? [], launchManaged: true,
            updatedAt: managed?.updatedAt ?? new Date().toISOString() });
      }
      for (const target of targets) {
        const listings = adapter.listings;
        const stamp = this.launchStamp(target.executable);
        let info: ConnectionInspection | undefined;
        try {
          const shared = listings && requested
            ? await listings.manualRefresh(target) : undefined;
          if (!shared && listings && command && !listings.due(target)) continue;
          if (!this.findAgentExecutable(target.executable, agent.adapterId)) throw new Error("CLI missing");
          info = shared ?? await adapter.inspect(target);
        } catch (error) {
          if (error instanceof ListingChanged) continue;
          if (target.launchManaged && !managed) listings?.forget(target.id);
          if (!command) listings?.forget(target.id);
          if (command && listings?.models(target)?.length) continue;
          if (!target.launchManaged || !managed) continue;
          // A failed launch says nothing about sign-in. Keep only the saved
          // menu for this exact installation, never a different account's
          // entitlements or a live model selection for an absent program.
          const previous = managed.executable === target.executable ? managed.inspection : undefined;
          if (previous) {
            const { subscription: _subscription, ...account } = previous.account;
            const observedAt = !previous.connected && previous.status?.state === "unavailable"
              ? previous.status.observedAt : Date.now();
            info = { connected: false, models: previous.models, account,
              ...(launchIssue && { launchIssue }),
              status: { state: "unavailable", observedAt, windows: [] } };
          }
        }
        if (stamp !== this.launchStamp(target.executable)) continue;
        if (await this.store.syncLaunchConnection(rows.find(row => row.id === target.id), target, info,
          catalog.preferences.revision ?? 0)) changed = true;
      }
    }
    return changed;
  }
  async inspect(id: string) {
    const connection = await this.store.get(id, false);
    const adapter = this.adapter(connection.adapterId);
    const stamp = this.launchStamp(connection.executable);
    const result = await adapter.listings?.manualRefresh(connection) ?? await adapter.inspect(connection);
    if (stamp !== this.launchStamp(connection.executable)) throw new ListingChanged();
    const { resetOffer: _resetOffer, ...metadata } = result;
    await this.store.saveInspection(connection, metadata);
    const models = adapter.listings?.models(connection);
    return models?.length ? { ...result, models } : result;
  }
  private async maintenanceTarget(id: string) {
    const connection = await this.store.get(id);
    const definition = this.adapter(connection.adapterId).versionMaintenance;
    if (!definition) throw new Error("Version maintenance is unavailable for this CLI");
    return { connection, definition };
  }
  async checkVersion(id: string, signal: AbortSignal) {
    const { connection, definition } = await this.maintenanceTarget(id);
    const env = await discoveryEnvironment();
    return this.maintenance.check(connection, definition, env, signal);
  }
  async upgrade(
    id: string,
    expected: { installedVersion: string; latestVersion: string },
    signal: AbortSignal,
  ) {
    const { connection, definition } = await this.maintenanceTarget(id);
    const env = await discoveryEnvironment();
    return this.maintenance.upgrade(connection, definition, expected, env, signal, async () => {
      const current = await this.store.get(id);
      return current.adapterId === connection.adapterId && current.executable === connection.executable;
    });
  }
  async redeemResetCredit(id: string, token: string) {
    const connection = await this.store.get(id);
    const adapter = this.adapter(connection.adapterId);
    if (!adapter.redeemResetCredit) return "refresh-required" as const;
    return adapter.redeemResetCredit(connection, token);
  }
  async invalidateAccount(id: string) {
    const connection = await this.store.get(id);
    this.adapter(connection.adapterId).invalidateAccount?.(id);
  }
  async login(id: string) {
    const connection = await this.store.get(id);
    const adapter = this.adapter(connection.adapterId);
    if (connection.authentication !== "isolated-cli" || !adapter.login)
      throw new Error("CLI account is managed externally");
    await adapter.login(connection);
  }
  async modelOptions(id: string, model: string, workspace?: string) {
    const connection = await this.store.get(id);
    if (!connection.models.includes(model)) {
      model = resolveCliModelVariant(this.profile(connection), {
        profileId: id, model, reasoningEffort: "none",
      }).model;
      if (!connection.models.includes(model)) throw new Error("CLI model is disabled");
    }
    const adapter = this.adapter(connection.adapterId);
    if (isRemotePath(workspace)) {
      if (!connection.enabled) throw new Error("CLI model is disabled");
      const remote = await this.remoteConnection(connection, workspace);
      const { models } = await adapter.inspect({ ...remote, models: [model] }, workspace);
      // Claude Code can expose a provider model through a named CLI preset.
      const options = models.find((entry) => entry.id === model) ??
        models.find((entry) => entry.name === model);
      return options ? { ...options, id: model } : { id: model, name: model, reasoningEfforts: [] };
    }
    const cached = connection.inspection?.models.find(
      (item) => item.id === model,
    );
    if (
      cached?.reasoningOptions &&
      (connection.adapterId !== "codex" ||
        cached.supportsFastMode !== undefined && connection.inspection?.account.subscription !== undefined)
    )
      return cached;
    const info = await adapter.inspect({
      ...connection,
      models: [model],
    }, workspace, "model-options");
    const { resetOffer: _resetOffer, ...metadata } = info;
    await this.store.saveInspection(connection, metadata, true);
    return (
      info.models.find((item) => item.id === model) ?? {
        id: model,
        name: model,
        reasoningEfforts: [],
      }
    );
  }
  async logout(id: string) {
    const connection = await this.store.get(id);
    const adapter = this.adapter(connection.adapterId);
    if (connection.authentication !== "isolated-cli" || !adapter.logout)
      throw new Error("CLI account is managed externally");
    await adapter.logout(connection);
    await this.store.saveMetadata(id, { connected: false, account: { state: "sign-in-required", managed: true, label: connection.name }, models: [] });
  }
  async cancelLogin(id: string) {
    const connection = await this.store.get(id);
    await this.adapter(connection.adapterId).cancelLogin?.(id);
  }
  private profile(c: AgentConnection): ModelProfile {
    const descriptor = this.adapter(c.adapterId).descriptor;
    const catalog = new Map(c.inspection?.models.map((model) => [model.id, model]));
    return {
      id: c.id,
      name: c.name,
      enabled: c.enabled,
      updatedAt: c.updatedAt,
      connection: {
        kind: "agent",
        adapterId: c.adapterId,
        adapterName: descriptor.name,
        instanceId: c.id,
      },
      providerId: descriptor.providerId,
      protocol: "openai-chat",
      baseUrl: "",
      hasApiKey: false,
      models: c.models,
      defaultModel: c.models[0] ?? "",
      modelConfigurations: Object.fromEntries(
        c.models.map((model) => {
          const metadata = catalog.get(model);
          return [
            model,
            {
              reasoningEfforts: metadata?.reasoningEfforts ?? [],
              cliReasoningOptions: metadata?.reasoningOptions ?? [],
              ...(metadata?.supportsFastMode ? { supportsFastMode: true } : {}),
              cliImages: metadata?.images ?? false,
              cliFiles: true,
            },
          ];
        }),
      ),
    };
  }
  async profiles(): Promise<ModelProfile[]> {
    return (await this.store.list()).map((connection) => this.profile(connection));
  }
  async subscriptionProfiles(native: readonly ModelProfile[]): Promise<ModelProfile[]> {
    const profiles: ModelProfile[] = [];
    for (const profile of native) {
      if (!profile.enabled || profile.connection?.kind !== "agent") continue;
      const info = await this.store.metadata(profile.id);
      if (!info?.account.subscription || info.account.state !== "connected") continue;
      const available = info.models.filter(model => profile.models.includes(model.id));
      const models = available.map(model => model.id);
      if (!models.length) continue;
      const modelConfigurations = Object.fromEntries(available.map(model => {
        const efforts = model.reasoningEfforts.filter(effort => effort !== "ultra");
        return [model.id, { reasoningEfforts: efforts.length ? efforts : ["default" as const], supportsImages: model.images ?? false }];
      }));
      profiles.push({
        ...profile, id: `subscription:${profile.id}`, nativeProfileId: profile.id, modelConfigurations,
        connection: { kind: "account", accountId: profile.id }, models, defaultModel: models[0]!,
      });
    }
    return profiles;
  }
  async subscriptionAdapter(profileId: string, model: string, effort: StartRunInput["selection"]["reasoningEffort"]) {
    if (!profileId.startsWith("subscription:")) throw new Error("Unknown subscription connection");
    const connection = await this.store.get(profileId.slice("subscription:".length));
    const adapter = this.adapter(connection.adapterId);
    if (!connection.enabled || !connection.models.includes(model) || !adapter.subscription)
      throw new Error("Enable this CLI model and refresh the connection.");
    return adapter.subscription(connection, model, effort);
  }
  async runtime(
    id: string,
    input: StartRunInput,
    hostTools?: RuntimePorts["hostTools"],
    historyInputBudget?: number,
    ask?: RuntimePorts["ask"],
  ): Promise<AgentRuntime> {
    const connection = await this.store.get(id);
    if (!connection.enabled) throw new Error("CLI model is disabled");
    if (!connection.models.includes(input.selection.model)) {
      const selection = resolveCliModelVariant(this.profile(connection), input.selection);
      if (!connection.models.includes(selection.model)) throw new Error("CLI model is disabled");
      input = { ...input, selection };
    }
    if (isRemotePath(input.workspacePath)) {
      // Check the local link before asking a remote provider to launch. A
      // remote binding has a different key, so loading it would look fresh.
      const local = await this.store.loadConversationBinding(id, input.sessionId, input.projectId || undefined);
      if (local?.nativeWorkspaceKey) {
        const failure = cliRunFailure(workspaceChanged(), connection.adapterId);
        this.diagnostic?.(failure.event, input.sessionId);
        throw failure.error;
      }
      return this.boundRuntime(
        id,
        await this.remoteConnection(connection, input.workspacePath),
        input,
        undefined,
        undefined,
        historyInputBudget,
      );
    }
    return this.boundRuntime(
      id, connection, input, undefined, hostTools, historyInputBudget, ask,
    );
  }
  private async remoteConnection(connection: AgentConnection, workspace: string) {
    if (connection.adapterId !== "codex" && connection.adapterId !== "claude")
      throw new Error("SSH_CLI_UNSUPPORTED");
    const executable = await prepareRemoteCli(
      connection.adapterId,
      workspace,
      currentCliProcessScope()?.signal,
    );
    return { ...connection, executable, authentication: "cli" as const };
  }
  async apiRuntime(
    adapter: ApiHarnessId,
    executable: string,
    lease: ModelWorkerTransportLease,
    input: StartRunInput,
    endpointIdentity: string,
    history?: ApiCliRoute["history"],
    compatibility = false,
    subscription = false,
    hostTools?: RuntimePorts["hostTools"],
    ask?: RuntimePorts["ask"],
  ): Promise<AgentRuntime> {
    if (isRemotePath(input.workspacePath))
      throw new Error("Choose Yomni or Pi for a remote workspace");
    const { id, home } = this.apiHome(adapter, executable, input.selection.profileId, endpointIdentity, lease.model, input.workspacePath);
    await mkdir(home, { recursive: true });
    const effort = input.selection.reasoningEffort;
    const cliEffort =
      effort !== "default" &&
      (adapter === "claude"
        ? effort !== "none" && effort !== "minimal"
        : effort !== "max" || (subscription && !compatibility));
    return this.boundRuntime(
      id,
      {
        id,
        adapterId: adapter,
        executable,
        name: this.adapter(adapter).descriptor.name,
        authentication: "isolated-cli",
        enabled: true,
        models: [lease.model],
        updatedAt: "",
      },
      {
        ...input,
        selection: {
          ...input.selection,
          model: lease.model,
          ...(cliEffort ? { cliReasoning: effort } : {}),
        },
      },
      {
        baseUrl: lease.baseUrl,
        compatibility,
        subscription,
        ...(subscription && !compatibility && lease.nativeTools
          ? { nativeTools: lease.nativeTools }
          : {}),
        ...(history ? { history } : {}),
        apiKey: lease.apiKey,
        model: lease.model,
        home,
      },
      hostTools,
      undefined,
      ask,
    );
  }
  apiHome(adapter: ApiHarnessId, executable: string, profileId: string, endpointIdentity: string, model: string, workspace?: string) {
    const id = createHash("sha256")
      .update(JSON.stringify([adapter, executable, profileId, endpointIdentity, model, workspace]))
      .digest("hex");
    return { id, home: join(this.store.root, "api-homes", id) };
  }
  private boundRuntime(
    id: string,
    connection: AgentConnection,
    input: StartRunInput,
    apiRoute?: ApiCliRoute,
    hostTools?: RuntimePorts["hostTools"],
    historyInputBudget?: number,
    ask?: RuntimePorts["ask"],
  ): AgentRuntime {
    const workspace = input.workspacePath;
    const remoteWorkspace = isRemotePath(workspace) ? workspace : undefined;
    const project = input.projectId || undefined;
    // Native history adoption writes a project + chat checkpoint for all
    // local adapters. Keep API, remote and unscoped callers in their own store.
    const sharedSession = !apiRoute && !remoteWorkspace && (!!project || connection.adapterId === "codex");
    const service = this;
    let location: string | undefined;
    let dispatchWorkspace: string | undefined;
    const pinned = (binding: ThreadBinding) => location && binding.requireSameThread
      ? { ...binding, nativeWorkspaceKey: location } : binding;
    const runtime = this.adapter(connection.adapterId).runtime(
      connection,
      input,
      {
        ...(connection.adapterId === "codex" && !apiRoute && !remoteWorkspace && { codexThreads: this.codexThreads }),
        ...(connection.adapterId !== "codex" && !apiRoute && !remoteWorkspace && {
          nativeThreads: new NativeThreadOwners(this.store.root, connection.adapterId, cliBusy),
        }),
        ...(historyInputBudget === undefined ? {} : { historyInputBudget }),
        ...(this.diagnostic ? { diagnostic: this.diagnostic } : {}),
        ...(apiRoute ? { apiRoute } : {}),
        ...(hostTools ? { hostTools } : {}),
        ...(ask ? { ask } : {}),
        ...(this.image ? { image: this.image } : {}),
        ...(this.file ? { file: this.file } : {}),
        ...(this.mcpServers ? { mcpServers: this.mcpServers } : {}),
        ...(this.inspectImage ? { inspectImage: this.inspectImage } : {}),
        load: async (session) => {
          const scoped = sharedSession ? await this.store.loadConversationBinding(id, session, project) : undefined;
          if (!scoped) return this.store.loadBinding(id, session, remoteWorkspace);
          if (scoped.nativeWorkspaceKey) {
            const current = await this.conversationWorkspace?.(session, project);
            if (!matchesNativeWorkspace(scoped.nativeWorkspaceKey, dispatchWorkspace, current)) throw workspaceChanged();
            location = scoped.nativeWorkspaceKey;
          }
          // Before project bindings were read by all native adapters, a chat
          // imported from history could already have sent a turn elsewhere.
          // Never replay that turn from the older import boundary.
          if (connection.adapterId !== "codex" && scoped.requireSameThread && !scoped.runId && !scoped.historyHash) {
            const legacy = await this.store.loadBinding(id, session);
            if (legacy && (legacy.pending || legacy.threadId !== scoped.threadId || legacy.lastMessageId !== scoped.lastMessageId))
              throw new Error("This chat has conflicting CLI history. Check the original session before sending again.");
          }
          return scoped;
        },
        save: (session, binding) => sharedSession
          ? this.store.saveConversationBinding(id, session, project, pinned(binding))
          : this.store.saveBinding(id, session, binding, remoteWorkspace),
        restoreUnsent: (session, pending, previous) => this.store.restoreUnsent(
          id, session, sharedSession ? { shared: true, project } : { shared: false, workspace: remoteWorkspace },
          pinned(pending), previous,
        ),
        approve: (params, context, call) => this.approve(params, context, call),
        approvalMode: () => this.approvalMode(),
        ...(this.codexSandbox ? {
          codexWindowsSandbox: this.codexWindowsSandbox,
          prepareCodexSandbox: (home, mode, request, useRpc) => this.codexSandbox!.ensure(
            home, request.workspacePath, mode, request, useRpc,
          ),
        } : {}),
      },
    );
    return {
      async *run(request) {
        if (
          (remoteWorkspace || isRemotePath(request.workspacePath)) &&
          request.workspacePath !== workspace
        )
          throw new Error("SSH_CLI_WORKSPACE_UNAVAILABLE");
        let release: (() => void) | undefined;
        try {
          if (request.sessionId !== input.sessionId ||
              (request.projectId !== undefined && request.projectId !== project) ||
              (workspace !== undefined && request.workspacePath !== undefined && workspace !== request.workspacePath))
            throw workspaceChanged();
          release = connection.adapterId === "codex"
            ? service.acquireCodexConversation(request.sessionId, sharedSession ? project : undefined)
            : sharedSession
              ? service.acquireLocalConversation(request.sessionId, project)
              : acquireCliOwner(service.store.root, ["binding", id, remoteWorkspace, request.sessionId], cliBusy);
          dispatchWorkspace = request.workspacePath;
          location = undefined;
          yield* runtime.run(request);
        } catch (error) {
          if (request.signal.aborted) throw error;
          const failure = cliRunFailure(error, connection.adapterId);
          service.diagnostic?.(failure.event, request.sessionId);
          throw failure.error;
        } finally {
          release?.();
          await releaseRemoteAttachments(request);
        }
      },
    };
  }
  async prepareStandaloneCodexSandbox(executable: string, home: string | undefined, context: ServiceCallContext, cwd?: string) {
    const mode = await this.codexWindowsSandbox();
    await this.codexSandbox?.ensure(home, cwd, mode, context, async (action) => {
      if (home) await mkdir(home, { recursive: true });
      const rpc = new CodexRpc(executable, home, cwd, undefined, undefined, mode, true);
      try {
        await rpc.initialize();
        await action(rpc);
      } finally {
        rpc.close();
      }
    });
    return mode;
  }
  readonly codexThreads: CodexThreadOwners;
  acquireLocalConversation(sessionId: string, project: string | undefined, busy = cliBusy) {
    return acquireCliOwner(this.store.root, ["conversation", project, sessionId], busy);
  }
  acquireCodexConversation(sessionId: string, project?: string) {
    // Terminal and API callers also know the global Codex chat ID. For local
    // projects reserve the same slot the other adapters use during a switch.
    const release = acquireCliOwner(this.store.root, ["codex-chat", sessionId], codexBusy);
    if (!project) return release;
    try {
      const shared = this.acquireLocalConversation(sessionId, project, codexBusy);
      return () => { try { shared(); } finally { release(); } };
    } catch (error) {
      release();
      throw error;
    }
  }
  close() {
    for (const adapter of this.registry.values()) adapter.close?.();
  }
  async taskConnections() {
    return (await this.store.list())
      .filter((c) => c.enabled && c.adapterId === "codex")
      .map((c) => ({
        id: c.id,
        name: c.name,
        models: c.models,
        capabilities: ["yomni.connection.image-generation"],
      }));
  }
  async runTask(
    input: import("@yomni/contracts/model-cli").ModelConnectionTaskInput,
    context: ToolContext,
  ) {
    if (input.capability !== "yomni.connection.image-generation")
      throw new Error("Connection capability unavailable");
    if (!input.connectionId)
      throw new Error(
        "CODEX_IMAGE_NOT_CONFIGURED: choose a Codex connection in Image generation settings / 请在生图设置中选择 Codex 连接",
      );
    const connection = await this.store.get(input.connectionId);
    const model = input.model || connection.models[0];
    if (
      !connection.enabled ||
      connection.adapterId !== "codex" ||
      !model ||
      !connection.models.includes(model)
    )
      throw new Error("CODEX_IMAGE_CONNECTION_DISABLED");
    const jobPath = join(
      this.store.root,
      "connection-jobs",
      `${randomUUID()}.json`,
    );
    let trace = {
      connectionId: connection.id,
      model,
      sessionId: context.sessionId,
      toolCallId: context.toolCallId ?? "",
      phase: "preparing",
      threadId: "",
      turnId: "",
      detail: "",
      updatedAt: new Date().toISOString(),
    };
    const progress = async (
      phase: string,
      threadId: string,
      turnId: string,
      detail?: string,
    ) => {
      trace = {
        ...trace,
        phase,
        threadId,
        turnId,
        detail: detail ?? trace.detail,
        updatedAt: new Date().toISOString(),
      };
      await writeJson(jobPath, trace);
    };
    await progress("preparing", "", "");
    try {
      const result = await runConnectionTask(
        input,
        context,
        async (references) =>
          this.adapter("codex").runtime(
            connection,
            {
              projectId: context.projectId ?? "",
              sessionId:
                context.sessionId as import("@yomni/contracts").SessionId,
              content: input.content,
              selection: {
                profileId: connection.id,
                model,
                reasoningEffort: "medium",
              },
            },
            {
              imageTask: { references, progress },
              ...(this.inspectImage ? { inspectImage: this.inspectImage } : {}),
              load: async () => undefined,
              save: async () => {},
              approve: async () => false,
              approvalMode: () => "ask",
            },
          ),
        async (bytes) => {
          if (!this.inspectImage)
            throw new Error(
              "Enable an image decoder provider before using image references",
            );
          return this.inspectImage(bytes);
        },
      );
      await progress("completed", trace.threadId, trace.turnId);
      return result;
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Codex CLI request failed";
      const previous = trace.detail;
      const phase = trace.phase;
      await progress(
        context.signal.aborted ? "cancelled" : "failed",
        trace.threadId,
        trace.turnId,
        message.slice(0, 1000),
      );
      throw new Error(
        `${message}\nCodex 阶段: ${phase}; 任务: ${trace.threadId || "尚未创建"}${previous ? `; CLI 错误: ${previous}` : ""}`,
      );
    }
  }
}
