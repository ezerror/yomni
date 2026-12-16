import { isRemotePath } from "@yomni/plugin-sdk/workspace-path";
import { mkdir } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { agentModelCatalogInputStamp } from "../transport/launch";
import type {
  AgentConnection,
  AgentRuntime,
  ConnectionAdapterDescriptor,
  ConnectionInspection,
  StartRunInput,
} from "@yomni/contracts";
import type { ConnectionAdapter, RuntimePorts } from "../adapter";
import type { AgentRpc } from "../transport/stdio-rpc";
import { AcpStdioRpc } from "../transport/acp-stdio-rpc";
import {
  initializeAcp,
  AcpOptionUpdates,
  acpModels,
  acpReasoningOptions,
  checkAcpOptions,
  currentAcpModel,
  selectAcpModel,
  type AcpSession,
} from "../protocols/acp-session";
import { AcpRuntime, type AcpDialect } from "../protocols/acp-runtime";
import { executionModeInstructions } from "../execution-instructions";
import type { InstructionLaunch } from "../protocols/acp-instructions";
import { workspaceInstructions } from "../protocols/acp-folder-context";
import { checkNativeHome } from "../native-session-home";
import { ModelListings } from "../model-listings";
import { AcpListingRefused, prepareAcpListingAccount, type ListingAccount } from "../protocols/acp-listing-account";

export interface AcpDefinition extends AcpDialect {
  keepRicherListings?: boolean;
  account?: ListingAccount;
  workspaceRule?: string;
  instructionLaunch?(root:string,text:string):Promise<InstructionLaunch>;
  id: string;
  name: string;
  executable: string;
  args: readonly string[];
  providerId: string;
  env?: NodeJS.ProcessEnv;
  /** Only creating a permanent session would reveal the model catalog. */
  manualCatalog?: boolean;
  inspectModels?(executable: string): Promise<ConnectionInspection["models"]>;
  resolveLaunch?(executable: string, signal?: AbortSignal): Promise<{
    args: readonly string[];
    listModels?(): Promise<ConnectionInspection["models"]>;
  } | undefined>;
}
export class AcpAdapter implements ConnectionAdapter {
  readonly listings: ModelListings | undefined;
  readonly descriptor: ConnectionAdapterDescriptor & Pick<AcpDefinition, "args">;
  constructor(
    private readonly definition: AcpDefinition,
    private readonly root: string,
    private readonly transport = (
      executable: string,
      args: readonly string[],
      env?: NodeJS.ProcessEnv,
      cwd?: string,
    ): AgentRpc => new AcpStdioRpc(executable, args, cwd, env),
  ) {
    if (definition.keepRicherListings)
      this.listings = new ModelListings(undefined, definition.extensions?.nativeRoot,
        // Managed local discovery has already resolved PATH. Don't scan every
        // installation directory on each read of a manually entered name.
        command => isAbsolute(command) ? agentModelCatalogInputStamp({ command }) : undefined);
    // Reading the launch environment can require the active vendor profile.
    // Keep registration independent of the state of any individual account.
    const { id, name, executable, args, providerId, manualCatalog } = definition;
    this.descriptor = {
      id, name, executable, args, providerId,
      protocol: "acp",
      capabilities: {
        isolatedLogin: false,
        modelDiscovery: !manualCatalog,
        manualModels: true,
        resume: true,
        approvals: true,
      },
    };
  }
  private connect(connection: AgentConnection, cwd?: string, args = this.definition.args, launch?:InstructionLaunch) {
    if (isRemotePath(cwd))
      return new AcpStdioRpc(
        connection.executable,
        this.definition.id === "custom-acp"
          ? (connection.launchArgs ?? [])
          : this.definition.args,
        cwd,
      );
    return this.transport(
      connection.executable,
      this.definition.id === "custom-acp"
        ? (connection.launchArgs ?? [])
        : launch?.args ? [...args, ...launch.args] : args,
      launch?.env ? { ...this.definition.env, ...launch.env } : this.definition.env,
      cwd,
    );
  }
  async inspect(connection: AgentConnection, workspace?: string, purpose?: "model-options"): Promise<ConnectionInspection> {
    if (connection.authentication === "isolated-cli")
      throw new AcpListingRefused("Reconnect using the account managed by this CLI.");
    const probe = () => this.probe(connection, workspace, purpose);
    return this.listings && !isRemotePath(workspace) && !purpose
      ? this.listings.refresh(connection, probe) : probe();
  }
  invalidateAccount(id: string) { this.listings?.forget(id); }
  close() { this.listings?.clear(); }
  private async probe(connection: AgentConnection, workspace?: string, purpose?: "model-options") {
    const root = isRemotePath(workspace) ? undefined : this.definition.extensions?.nativeRoot;
    const initial = root?.();
    const assertCurrent = () => checkNativeHome(initial, root?.());
    if (!isRemotePath(workspace))
      await prepareAcpListingAccount(this.definition, this.definition.env ?? {}, connection.authentication, assertCurrent);
    const result = await this.listModels(connection, workspace, purpose, assertCurrent);
    assertCurrent();
    return result;
  }
  private async listModels(connection: AgentConnection, workspace: string | undefined, purpose: "model-options" | undefined, assertCurrent: () => void): Promise<ConnectionInspection> {
    const remote = isRemotePath(workspace);
    const launch = remote ? undefined : await this.definition.resolveLaunch?.(connection.executable);
    assertCurrent();
    const account = { state: "connected", label: this.descriptor.name, managed: false } as const;
    if (!remote && !purpose) {
      const models = await (launch?.listModels?.() ?? this.definition.inspectModels?.(connection.executable));
      if (models?.length) return { connected: true, account, models };
    }
    const cwd = remote && workspace ? workspace : join(this.root, "probes", connection.id);
    if (!remote) await mkdir(cwd, { recursive: true });
    assertCurrent();
    const rpc = this.connect(connection, cwd, launch?.args);
    const configurations = new AcpOptionUpdates();
    const unsubscribe = rpc.subscribe((message) => {
      configurations.receive(message);
      if (message.id !== undefined && message.method)
        rpc.reject(message.id, "Inspection cannot perform actions");
    });
    try {
      const handshake = await initializeAcp(rpc, false, this.definition.extensions?.clientMeta);
      const extensions = this.definition.extensions;
      if (extensions?.authenticate) await extensions.authenticate(rpc, handshake);
      if (this.definition.manualCatalog) return { connected: true, account, models: connection.models.map(id => ({
        id, name: id, reasoningEfforts: [], images: !extensions?.dropsPromptImages && handshake.agentCapabilities?.promptCapabilities?.image === true,
      })) };
      if (extensions?.catalog) return { connected: true, account, models: await extensions.catalog(rpc, handshake) };
      const session = configurations.take(await rpc.request<AcpSession>("session/new", {
        cwd,
        mcpServers: [],
      }));
      const menu = extensions?.sessionModels?.(session);
      const models = (menu ?? acpModels(session)).map((model) => ({
        ...model,
        images: !extensions?.dropsPromptImages && handshake.agentCapabilities?.promptCapabilities?.image === true,
      }));
      if (menu) return { connected: true, account, models };
      // Inspect only enabled models when the CLI exposes a large model catalog.
      const current = currentAcpModel(session);
      for (const model of models) {
        if (models.length > 20 && !connection.models.includes(model.id))
          continue;
        // The initial menu describes the original model, even after querying another model.
        const selected = current === model.id ? session :
          checkAcpOptions(session, configurations.take(await selectAcpModel(rpc, session, model.id)), { model: model.id });
        Object.assign(model, {
          reasoningOptions: acpReasoningOptions(selected),
        });
      }
      return {
        connected: true,
        account,
        models,
      };
    } finally {
      unsubscribe();
      rpc.close();
      await rpc.waitForExit?.();
    }
  }
  runtime(
    connection: AgentConnection,
    input: StartRunInput,
    ports: RuntimePorts,
  ): AgentRuntime {
    const text = executionModeInstructions(input.executionMode);
    const create = (instructions?:InstructionLaunch) => new AcpRuntime(
      (cwd, signal) => {
        if (isRemotePath(cwd) || !this.definition.resolveLaunch) return this.connect(connection, cwd, undefined, instructions);
        return this.definition.resolveLaunch(connection.executable, signal).then(launch => {
          signal.throwIfAborted();
          return this.connect(connection, cwd, launch?.args, instructions);
        });
      },
      ports,
      input.selection,
      this.definition,
      text,
      this.listings?.observe(connection),
    );
    const prepare = this.definition.instructionLaunch;
    const rule = this.definition.workspaceRule;
    if (!rule && (!prepare || !text)) return create();
    const root = this.root;
    return {
      async *run(request) {
        request.signal.throwIfAborted();
        const workspace = request.workspacePath;
        if (isRemotePath(workspace) || (rule && !workspace)) {
          if (!text) return yield* create().run(request);
          throw new Error("Use a local project for this CLI's file-based goal mode.");
        }
        const files = rule && workspace
          ? await workspaceInstructions(workspace, rule, text, request.signal)
          : await prepare!(root, text!);
        try {
          yield* create(files).run(request);
        } finally {
          await files.release().catch(() => ports.diagnostic?.({
            level:"warn",operation:"cli.acp.instructions-cleanup",code:"STORAGE_FAILED",
          },request.sessionId));
        }
      },
    };
  }
}
