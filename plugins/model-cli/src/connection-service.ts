import { subscriptionModelProfileId } from "@yomni/contracts";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { writeJson } from "./atomic-json";
import { runConnectionTask } from "./connection-task-runner";
import { isRemotePath } from "@yomni/plugin-sdk/workspace-path";
import { releaseRemoteAttachments } from "./protocols/local-attachments";
import type {
  AgentConnectionInput,
  AgentRuntime,
  ModelProfile,
  StartRunInput,
  ToolContext,
} from "@yomni/contracts";
import type { RuntimePorts, ConnectionAdapter } from "./adapter";
import { ConnectionStore } from "./connection-store";
import { discoverClis } from "./discovery";
import { createAdapters } from "./adapters/registry";

export class ConnectionService {
  approvalMode: () => import("@yomni/contracts").ApprovalMode = () => "ask";
  private readonly registry = new Map<string, ConnectionAdapter>();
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
  discover() {
    return discoverClis(this.adapters());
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
    if (
      input.subscription?.enabled &&
      !this.adapter(input.adapterId).subscription
    )
      throw new Error(
        "This connection does not provide subscription inference",
      );
    return this.store.save(input);
  }
  async inspect(id: string) {
    const connection = await this.store.get(id);
    const result = await this.adapter(connection.adapterId).inspect(connection);
    await this.store.saveMetadata(id, { ...result, checkedAt: Date.now() });
    return result;
  }
  async login(id: string) {
    const connection = await this.store.get(id);
    const adapter = this.adapter(connection.adapterId);
    if (connection.authentication !== "isolated-cli" || !adapter.login)
      throw new Error("CLI account is managed externally");
    await this.store.clearMetadata(id);
    await adapter.login(connection);
  }
  async modelOptions(id: string, model: string) {
    const connection = await this.store.get(id);
    if (!connection.models.includes(model))
      throw new Error("CLI model is disabled");
    const inspection = await this.store.metadata(id);
    const cached = inspection?.models.find((item) => item.id === model);
    if (
      cached?.reasoningOptions &&
      (connection.adapterId !== "codex" ||
        (cached.supportsFastMode !== undefined &&
          Date.now() - (inspection?.checkedAt ?? 0) < 15 * 60_000))
    )
      return cached;
    const info = await this.adapter(connection.adapterId).inspect({
      ...connection,
      models: [model],
    });
    await this.store.saveMetadata(id, { ...info, checkedAt: Date.now() });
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
    await this.store.clearMetadata(id);
  }
  async cancelLogin(id: string) {
    const connection = await this.store.get(id);
    await this.adapter(connection.adapterId).cancelLogin?.(id);
  }
  async profiles(): Promise<ModelProfile[]> {
    return Promise.all(
      (await this.store.list()).map(async (c) => {
        const info = await this.store.metadata(c.id);
        const windows = info?.quota?.windows ?? [];
        const summary =
          windows.find((item) => item.minutes === 7 * 24 * 60) ?? windows[0];
        return {
          ...(summary && info?.quota
            ? { quota: { ...summary, observedAt: info.quota.observedAt } }
            : {}),
          id: c.id,
          name: c.name,
          enabled: c.enabled,
          updatedAt: c.updatedAt,
          connection: {
            kind: "agent" as const,
            adapterId: c.adapterId,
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
                  ...(c.allowFastMode === false
                    ? { supportsFastMode: false }
                    : metadata?.supportsFastMode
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
  async subscriptionProfiles(): Promise<ModelProfile[]> {
    const profiles: ModelProfile[] = [];
    for (const connection of await this.store.list()) {
      const adapter = this.adapter(connection.adapterId);
      if (!connection.subscription?.enabled || !adapter.subscription) continue;
      const info = await this.store.metadata(connection.id);
      if (info?.account.state !== "connected" || !info.account.subscription)
        continue;
      const models = connection.subscription.models.filter((id) =>
        info.models.some((m) => m.id === id),
      );
      profiles.push({
        id: subscriptionModelProfileId(connection.id),
        name: connection.name,
        connection: { kind: "account", accountId: connection.id },
        providerId: adapter.descriptor.providerId,
        protocol: "openai-chat",
        baseUrl: "",
        hasApiKey: false,
        enabled: true,
        models,
        availableModels: info.models.map((model) => model.id),
        ...(connection.subscription.defaultHarness
          ? { defaultHarness: connection.subscription.defaultHarness }
          : {}),
        modelBudgets: connection.subscription.modelBudgets ?? {},
        defaultModel: models[0] ?? "",
        modelConfigurations: Object.fromEntries(
          info.models.map((model) => {
            const id = model.id;
            return [
              id,
              {
                supportsImages: model.images ?? false,
                reasoningEfforts: model.reasoningEfforts,
                ...connection.subscription?.modelConfigurations?.[id],
              },
            ];
          }),
        ),
        updatedAt: connection.updatedAt,
      });
    }
    return profiles;
  }
  async subscriptionAdapter(
    profileId: string,
    model: string,
    reasoning: import("@yomni/contracts").ReasoningEffort,
  ) {
    const profile = (await this.subscriptionProfiles()).find(
      (item) => item.id === profileId,
    );
    if (
      !profile ||
      !profile.models.includes(model) ||
      profile.connection?.kind !== "account"
    )
      throw new Error(
        "This subscription model is unavailable. Refresh its model source.",
      );
    const connection = await this.store.get(profile.connection.accountId);
    const adapter = await this.adapter(connection.adapterId).subscription!(
      connection,
      model,
      reasoning,
    );
    const maximum = profile.modelBudgets?.[model]?.maxOutputTokens;
    return {
      async *stream(request: import("@yomni/model-transport").ModelRequest) {
        yield* adapter.stream({
          ...request,
          ...(maximum === undefined
            ? {}
            : {
                maxOutputTokens: Math.min(
                  request.maxOutputTokens ?? maximum,
                  maximum,
                ),
              }),
        });
      },
    };
  }
  async runtime(id: string, input: StartRunInput): Promise<AgentRuntime> {
    if (isRemotePath(input.workspacePath))
      throw new Error("SSH 项目请使用 API 模型与远程工具；暂不支持 CLI 模型");
    const connection = await this.store.get(id);
    if (
      !connection.enabled ||
      !connection.models.includes(input.selection.model)
    )
      throw new Error("CLI model is disabled");
    const runtime = this.adapter(connection.adapterId).runtime(
      connection,
      connection.allowFastMode === false
        ? { ...input, selection: { ...input.selection, fastMode: false } }
        : input,
      {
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
