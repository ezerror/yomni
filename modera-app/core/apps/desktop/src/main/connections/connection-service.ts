import type {
  AgentConnectionInput,
  AgentRuntime,
  ModelProfile,
  StartRunInput,
  ToolContext,
} from "@modera/contracts";
import type { RuntimePorts, ConnectionAdapter } from "./adapter";
import { ConnectionStore } from "./connection-store";
import { discoverClis } from "./discovery";
import { createAdapters } from "./adapters/registry";

export class ConnectionService {
  approvalMode: () => import("@modera/contracts").ApprovalMode = () => "ask";
  private readonly registry = new Map<string, ConnectionAdapter>();
  image: RuntimePorts["image"];
  file: RuntimePorts["file"];
  mcpServers: RuntimePorts["mcpServers"];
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
    const connection = await this.store.get(id);
    if (!connection.models.includes(model))
      throw new Error("CLI model is disabled");
    const cached = (await this.store.metadata(id))?.models.find(
      (item) => item.id === model,
    );
    if (cached?.reasoningOptions) return cached;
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
  async profiles(): Promise<ModelProfile[]> {
    return Promise.all(
      (await this.store.list()).map(async (c) => {
        const info = await this.store.metadata(c.id);
        return {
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
    const connection = await this.store.get(id);
    if (
      !connection.enabled ||
      !connection.models.includes(input.selection.model)
    )
      throw new Error("CLI model is disabled");
    return this.adapter(connection.adapterId).runtime(connection, input, {
      ...(this.image ? { image: this.image } : {}),
      ...(this.file ? { file: this.file } : {}),
      ...(this.mcpServers ? { mcpServers: this.mcpServers } : {}),
      load: (session) => this.store.loadBinding(id, session),
      save: (session, binding) => this.store.saveBinding(id, session, binding),
      approve: (params, context) => this.approve(params, context),
      approvalMode: () => this.approvalMode(),
    });
  }
  close() {
    for (const adapter of this.registry.values()) adapter.close?.();
  }
}
