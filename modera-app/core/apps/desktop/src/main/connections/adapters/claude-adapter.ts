import type {
  AgentConnection,
  ConnectionInspection,
  StartRunInput,
} from "@modera/contracts";
import type { ConnectionAdapter, RuntimePorts } from "../adapter";
import { probeCli } from "../transport/probe";
import { ClaudeChannel } from "../protocols/claude-channel";
import { ClaudeRuntime } from "../protocols/claude-runtime";

export class ClaudeAdapter implements ConnectionAdapter {
  readonly descriptor = {
    id: "claude",
    name: "Claude Code",
    executable: "claude",
    providerId: "anthropic",
    protocol: "claude-json" as const,
    capabilities: {
      isolatedLogin: false,
      modelDiscovery: true,
      manualModels: true,
      resume: true,
      approvals: true,
    },
  };
  async inspect(connection: AgentConnection): Promise<ConnectionInspection> {
    const result = await probeCli(connection.executable, ["auth", "status"]);
    let auth: { loggedIn?: boolean; email?: string };
    try {
      auth = JSON.parse(result.stdout);
    } catch {
      throw new Error(
        "CLI does not support Claude authentication inspection; check the executable and version",
      );
    }
    const channel = new ClaudeChannel(connection.executable);
    try {
      const initialized = await channel.initialize();
      return {
        connected: true,
        account: {
          state:
            result.code === 0 && auth.loggedIn
              ? "connected"
              : "sign-in-required",
          label: auth.email ?? "Claude Code",
          managed: false,
        },
        models: (initialized.models ?? []).map((model) => ({
          id: model.value,
          name: model.displayName,
          reasoningEfforts: [],
          images: true,
          reasoningOptions: model.supportsEffort
            ? (model.supportedEffortLevels ?? []).map((id) => ({
                id,
                label: id,
              }))
            : [],
        })),
      };
    } finally {
      channel.close();
    }
  }

  runtime(
    connection: AgentConnection,
    input: StartRunInput,
    ports: RuntimePorts,
  ) {
    return new ClaudeRuntime(connection.executable, ports, input.selection);
  }
}
