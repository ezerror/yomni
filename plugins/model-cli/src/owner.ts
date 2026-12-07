import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import { AGENT_RUNTIME_CONTRACT, type AgentRunInvocation } from "@yomni/contracts";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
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
} from "@yomni/contracts";
import {
  MODEL_CLI_RUNTIME_CONTRACT,
  type ModelCliRunInput,
  type ModelCliEvent,
  type AgentConnectionInput,
} from "@yomni/contracts/model-cli";
import type { ImageCodecInspection } from "@yomni/contracts/image-codec";
import { AttachmentClient } from "@yomni/plugin-sdk/attachments";
import { ConnectorsClient } from "@yomni/plugin-sdk/connectors";
import { AgentToolsClient } from "@yomni/plugin-sdk/agent-tools";
import { CodexSandboxSetup } from "./adapters/codex-sandbox-setup";
import { codexApproval } from "./adapters/codex-permissions";
import { ConnectionService } from "./connection-service";
import { ConnectionStore } from "./connection-store";
import { CliProcessScope } from "./transport/process-scope";
import { cliResetInput, cliUpgradeInput, connectionInput, discoveryInput, identifier, runInput } from "./schemas";
import { apiHarnessProtocols, apiHarnessRuntimeId, type ApiHarnessId } from "./api-harness";
import type { ModelWorkerTransportLease } from "@yomni/contracts/model-background-transport";
import { HostToolGateway } from "./protocols/host-tool-gateway";
import { isRemotePath } from "@yomni/plugin-sdk/workspace-path";
import { withWorkspaceOperation } from "@yomni/plugin-sdk/workspace-services";
import { ConversationWorkspaceClient } from "@yomni/plugin-sdk/workspace-bindings";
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
  private discovery: Promise<void> | undefined;
  private managedTerminalExecutables: ReadonlyMap<string, string> = new Map();
  private discoveryTimer?: ReturnType<typeof setInterval>;
  private readonly discoveryListeners = new Set<(value: unknown) => void>();
  private readonly terminalProviders = new Map<string, ManagedTerminalProvider>();
  constructor(private readonly host: PluginContext) {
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
    this.launcher = new CliAgentLaunchService(
      this.connections,
      (adapterId) =>
        Object.hasOwn(apiHarnessProtocols, adapterId)
          ? apiHarnessRuntimeId(host.pluginId, adapterId as ApiHarnessId)
          : undefined,
      (binding) => Boolean(this.localTerminalProvider(binding)) || terminalProviderAvailable(host, binding),
    );
    this.connections.approvalMode = () => this.current().mode;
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
      await this.host.services!.registry!.call("publish", {
        id: "connections",
        kind: "cli",
        profiles: await this.connections.profiles(),
        service: {
          id: `${this.host.pluginId}.runtime`,
          ...MODEL_CLI_RUNTIME_CONTRACT,
        },
        agentRuntime: {
          id: `${this.host.pluginId}.native-runtime`,
          ...AGENT_RUNTIME_CONTRACT,
        },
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
  private refreshDiscovery(): Promise<void> {
    if (this.discovery) return this.discovery;
    this.discovery = (async () => {
      if (this.host.signal.aborted) return;
      const changed = await this.connections.refreshInstallations();
      const managed = await this.launcher.managedTerminalExecutables();
      const managedChanged = !isDeepStrictEqual(managed, this.managedTerminalExecutables);
      this.managedTerminalExecutables = managed;
      if (changed || managedChanged) this.notifyDiscoveryChanged();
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
  async findManagedTerminalExecutable(id: string, signal: AbortSignal) {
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
  terminalLaunch(raw: unknown, context: ServiceCallContext) {
    this.requireProcess(context);
    const input = managedTerminalLaunchInput.parse(raw);
    return this.launcher.redeem(
      input.ticket,
      context.projectId,
      async (target, selection) => {
        assertServiceCallPermissions(context, [
          "yomni.models.use",
          "yomni.models.generate",
        ]);
        if (!context.ownerSignal)
          throw new Error("Managed model launches require a terminal plugin");
        const lifetime = AbortSignal.any([
          input.lifetime,
          this.host.signal,
          context.ownerSignal,
          ...(context.authorizationSignal ? [context.authorizationSignal] : []),
        ]);
        lifetime.throwIfAborted();
        return prepareManagedTerminal(
          this.host, this.connections, target, selection, context, lifetime,
          this.localTerminalProvider(target.provider),
        );
      },
      context.sessionId,
      context,
    );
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
        if (launchCatalogInput.parse(raw).refresh) await this.refreshDiscovery();
        return this.launcher.catalog();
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
        return this.launcher.redeem(terminalLaunchTicketInput.parse(raw).ticket, context.projectId, undefined, undefined, context);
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
        const catalog = await this.launcher.save(raw);
        this.notifyDiscoveryChanged();
        return catalog;
      }
      if (method === "save") {
        const input = connectionInput.parse(raw) as AgentConnectionInput;
        const result = await this.connections.save(input);
        if (!result.enabled) {
          this.revoke(result.id);
          await this.endLogin(result.id);
        }
        await this.publish();
        return result;
      }
      const id = identifier.parse((raw as { id: string }).id);
      if (method === "cancelLogin") return this.endLogin(id);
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
  harnessExecutable(adapter: ApiHarnessId) {
    return this.connections.harnessExecutable(adapter);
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
      executor && supportsHandoff
        ? { executor, maxResultTokens: dependencies.context?.maxToolResultTokens }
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
    tools?: { executor: AgentToolExecutor; maxResultTokens: number | undefined },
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
        gateway = new HostToolGateway(request, tools.executor, tools.maxResultTokens);
      const endpoint = await gateway?.open();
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
            )
          : this.connections.runtime(
              input.profileId, start, endpoint, historyInputBudget,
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
    this.discoveryListeners.clear();
    for (const items of this.active.values())
      for (const value of items) value.abort();
    this.connections.close();
    await Promise.all([...this.calls].map((scope) => scope.close()));
    await this.store.flush();
  }
}
