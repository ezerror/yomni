import { isRemotePath } from "@yomni/plugin-sdk/workspace-path";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type {
  AgentConnection,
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
  selectAcpModel,
  type AcpSession,
} from "../protocols/acp-session";
import { AcpRuntime, type AcpActivityProvider } from "../protocols/acp-runtime";
import type { AcpToolFormat } from "../protocols/acp-tool-format";

export interface AcpDefinition {
  toolFormat?: AcpToolFormat;
  activity?: AcpActivityProvider;
  id: string;
  name: string;
  executable: string;
  args: readonly string[];
  providerId: string;
}
export class AcpAdapter implements ConnectionAdapter {
  readonly descriptor: ConnectionAdapterDescriptor;
  constructor(
    private readonly definition: AcpDefinition,
    private readonly root: string,
    private readonly transport = (
      executable: string,
      args: readonly string[],
    ): AgentRpc => new AcpStdioRpc(executable, args),
  ) {
    const { toolFormat: _format, activity: _activity, ...descriptor } = definition;
    this.descriptor = {
      ...descriptor,
      protocol: "acp",
      capabilities: {
        isolatedLogin: false,
        modelDiscovery: true,
        manualModels: true,
        resume: true,
        approvals: true,
      },
    };
  }
  private connect(connection: AgentConnection, cwd?: string) {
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
        : this.definition.args,
    );
  }
  async inspect(connection: AgentConnection): Promise<ConnectionInspection> {
    const cwd = join(this.root, "probes", connection.id);
    await mkdir(cwd, { recursive: true });
    const rpc = this.connect(connection);
    const configurations = new AcpOptionUpdates();
    const unsubscribe = rpc.subscribe((message) => {
      configurations.receive(message);
      if (message.id !== undefined && message.method)
        rpc.reject(message.id, "Inspection cannot perform actions");
    });
    try {
      const handshake = await initializeAcp(rpc);
      const session = configurations.take(await rpc.request<AcpSession>("session/new", {
        cwd,
        mcpServers: [],
      }));
      const models = acpModels(session).map((model) => ({
        ...model,
        images: handshake.agentCapabilities?.promptCapabilities?.image === true,
      }));
      // Inspect only enabled models when the CLI exposes a large model catalog.
      for (const model of models) {
        if (models.length > 20 && !connection.models.includes(model.id))
          continue;
        const selected = configurations.take(await selectAcpModel(rpc, session, model.id));
        Object.assign(model, {
          reasoningOptions: acpReasoningOptions(selected),
        });
      }
      return {
        connected: true,
        account: {
          state: "connected",
          label: this.descriptor.name,
          managed: false,
        },
        models,
      };
    } finally {
      unsubscribe();
      rpc.close();
    }
  }
  runtime(
    connection: AgentConnection,
    input: StartRunInput,
    ports: RuntimePorts,
  ) {
    return new AcpRuntime(
      (cwd?: string) => this.connect(connection, cwd),
      ports,
      input.selection,
      this.definition.toolFormat,
      this.definition.activity,
    );
  }
}
