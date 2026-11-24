import { createHash, randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { writeJson } from "./atomic-json";
import { runConnectionTask } from "./connection-task-runner";
import { isRemotePath } from "@yomni/plugin-sdk/workspace-path";
import { releaseRemoteAttachments } from "./protocols/local-attachments";
import type {
  AgentConnectionInput,
  AgentConnection,
  AgentRuntime,
  CliDiscoveryInput,
  CliInstallation,
  ModelProfile,
  StartRunInput,
  ToolContext,
} from "@yomni/contracts";
import type { RuntimePorts, ConnectionAdapter } from "./adapter";
import { ConnectionStore } from "./connection-store";
import { discoverClis, discoveryEnvironment, findCli, withCliVersion } from "./discovery";
import { createAdapters } from "./adapters/registry";
import type { ApiCliRoute, ApiHarnessId } from "./api-harness";
import type { ModelWorkerTransportLease } from "@yomni/contracts/model-background-transport";
import { isDeepStrictEqual } from "node:util";

const cliDefaultModel = "default";

function detectedConnectionId(adapter: string) {
  const hex = createHash("sha256").update("yomni.model-cli:" + adapter).digest("hex");
  return hex.replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/, "$1-$2-8$3-8$4-$5");
}

export class ConnectionService {
  approvalMode: () => import("@yomni/contracts").ApprovalMode = () => "ask";
  private readonly registry = new Map<string, ConnectionAdapter>();
  private installations: readonly CliInstallation[] = [];
  private discoveryEnv = process.env;
  image: RuntimePorts["image"];
  file: RuntimePorts["file"];
  mcpServers: RuntimePorts["mcpServers"];
  inspectImage: RuntimePorts["inspectImage"];
  approve: (input: unknown, context: ToolContext) => Promise<boolean> =
    async () => false;
  constructor(
    readonly store: ConnectionStore,
    openUrl: (url: string) => Promise<void>,
    adapters?: readonly ConnectionAdapter[],
  ) {
    for (const adapter of adapters ?? createAdapters(store.root, openUrl))
      this.register(adapter);
  }
  async refreshInstallations(): Promise<boolean> {
    this.discoveryEnv = await discoveryEnvironment();
    const next = discoverClis(this.adapters(), this.discoveryEnv);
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
  }
  adapters() {
    return [...this.registry.values()].map((a) => a.descriptor);
  }
  private adapter(id: string) {
    const adapter = this.registry.get(id);
    if (!adapter) throw new Error("Unsupported connection adapter");
    return adapter;
  }
  save(input: AgentConnectionInput) {
    const { capabilities } = this.adapter(input.adapterId).descriptor;
    if (input.authentication === "isolated-cli" && !capabilities.isolatedLogin)
      throw new Error("This CLI manages its own account");
    return this.store.save(input);
  }
  async inspect(id: string) {
    const connection = await this.store.get(id);
    const result = await this.adapter(connection.adapterId).inspect(connection);
    await this.store.saveMetadata(id, result);
    return result;
  }
  async login(id: string) {
    const connection = await this.store.get(id);
    const adapter = this.adapter(connection.adapterId);
    if (connection.authentication !== "isolated-cli" || !adapter.login)
      throw new Error("CLI account is managed externally");
    await adapter.login(connection);
  }
  async modelOptions(id: string, model: string) {
    const connection = await this.runtimeConnection(id);
    if (!connection.models.includes(model))
      throw new Error("CLI model is disabled");
    if (connection.id === detectedConnectionId(connection.adapterId))
      return { id: model, name: model, reasoningEfforts: [] };
    const cached = (await this.store.metadata(id))?.models.find(
      (item) => item.id === model,
    );
    if (
      cached?.reasoningOptions &&
      (connection.adapterId !== "codex" ||
        cached.supportsFastMode !== undefined)
    )
      return cached;
    const info = await this.adapter(connection.adapterId).inspect({
      ...connection,
      models: [model],
    });
    await this.store.saveMetadata(id, info);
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
  }
  async cancelLogin(id: string) {
    const connection = await this.store.get(id);
    await this.adapter(connection.adapterId).cancelLogin?.(id);
  }
  private detectedConnections(configured: readonly AgentConnection[]): AgentConnection[] {
    const configuredAdapters = new Set(configured.map((item) => item.adapterId));
    return this.installations.flatMap(({ adapterId, executable }) => {
      if (!executable || configuredAdapters.has(adapterId)) return [];
      return [{
        id: detectedConnectionId(adapterId),
        adapterId,
        name: this.adapter(adapterId).descriptor.name,
        executable,
        authentication: "cli",
        enabled: true,
        models: [cliDefaultModel],
        updatedAt: new Date(0).toISOString(),
      }];
    });
  }
  private async runtimeConnection(id: string): Promise<AgentConnection> {
    const configured = await this.store.list();
    const connection = configured.find((item) => item.id === id) ??
      this.detectedConnections(configured).find((item) => item.id === id);
    if (!connection) throw new Error("Connection not found");
    return connection;
  }
  async profiles(): Promise<ModelProfile[]> {
    const configured = await this.store.list();
    return Promise.all(
      [...configured, ...this.detectedConnections(configured)].map(async (c) => {
        const info = await this.store.metadata(c.id);
        return {
          id: c.id,
          name: c.name,
          enabled: c.enabled,
          updatedAt: c.updatedAt,
          connection: {
            kind: "agent" as const,
            adapterId: c.adapterId,
            adapterName: this.adapter(c.adapterId).descriptor.name,
            instanceId: c.id,
          },
          providerId: this.adapter(c.adapterId).descriptor.providerId,
          protocol: "openai-chat" as const,
          baseUrl: "",
          hasApiKey: false,
          models: c.models,
          defaultModel: c.models[0] ?? "",
          modelConfigurations: Object.fromEntries(
            c.models.map((model) => {
              const metadata = info?.models.find((m) => m.id === model);
              return [
                model,
                {
                  reasoningEfforts: metadata?.reasoningEfforts ?? [],
                  cliReasoningOptions: metadata?.reasoningOptions ?? [],
                  ...(metadata?.supportsFastMode
                    ? { supportsFastMode: true }
                    : {}),
                  cliImages: metadata?.images ?? false,
                  cliFiles: true,
                },
              ];
            }),
          ),
        };
      }),
    );
  }
  async runtime(id: string, input: StartRunInput): Promise<AgentRuntime> {
    if (isRemotePath(input.workspacePath))
      throw new Error("SSH 项目请使用 API 模型与远程工具；暂不支持 CLI 模型");
    const connection = await this.runtimeConnection(id);
    if (
      !connection.enabled ||
      !connection.models.includes(input.selection.model)
    )
      throw new Error("CLI model is disabled");
    return this.boundRuntime(id, connection, input);
  }
  async harnessExecutable(adapter: ApiHarnessId): Promise<string | undefined> {
    const configured = (await this.store.list())
      .filter((item) => item.enabled && item.adapterId === adapter)
      .map((item) => item.executable);
    for (const candidate of new Set(configured)) {
      const { executable } = findCli(adapter, candidate, this.discoveryEnv);
      if (executable) return executable;
    }
    return this.installations.find((item) => item.adapterId === adapter)?.executable ??
      findCli(adapter, this.adapter(adapter).descriptor.executable, this.discoveryEnv).executable;
  }
  async apiRuntime(
    adapter: ApiHarnessId,
    executable: string,
    lease: ModelWorkerTransportLease,
    input: StartRunInput,
    endpointIdentity: string,
    history?: ApiCliRoute["history"],
  ): Promise<AgentRuntime> {
    if (isRemotePath(input.workspacePath))
      throw new Error("Choose Yomni or Pi for a remote workspace");
    const id = createHash("sha256")
      .update(
        JSON.stringify([
          adapter,
          executable,
          input.selection.profileId,
          endpointIdentity,
          lease.model,
          input.workspacePath,
        ]),
      )
      .digest("hex");
    const home = join(this.store.root, "api-homes", id);
    await mkdir(home, { recursive: true });
    const effort = input.selection.reasoningEffort;
    const cliEffort =
      effort !== "default" &&
      (adapter === "claude"
        ? effort !== "none" && effort !== "minimal"
        : effort !== "max");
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
        ...(history ? { history } : {}),
        apiKey: lease.apiKey,
        model: lease.model,
        home,
      },
    );
  }
  private boundRuntime(
    id: string,
    connection: AgentConnection,
    input: StartRunInput,
    apiRoute?: ApiCliRoute,
  ): AgentRuntime {
    const runtime = this.adapter(connection.adapterId).runtime(
      connection,
      input,
      {
        ...(apiRoute ? { apiRoute } : {}),
        ...(id === detectedConnectionId(connection.adapterId) ? { useCliDefaultModel: true } : {}),
        ...(this.image ? { image: this.image } : {}),
        ...(this.file ? { file: this.file } : {}),
        ...(this.mcpServers ? { mcpServers: this.mcpServers } : {}),
        ...(this.inspectImage ? { inspectImage: this.inspectImage } : {}),
        load: (session) => this.store.loadBinding(id, session),
        save: (session, binding) =>
          this.store.saveBinding(id, session, binding),
        approve: (params, context) => this.approve(params, context),
        approvalMode: () => this.approvalMode(),
      },
    );
    return {
      async *run(request) {
        if (isRemotePath(request.workspacePath))
          throw new Error(
            "SSH 项目请使用 API 模型与远程工具；暂不支持 CLI 模型",
          );
        try {
          yield* runtime.run(request);
        } finally {
          await releaseRemoteAttachments(request);
        }
      },
    };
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
