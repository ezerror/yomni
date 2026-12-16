import type {
  AgentConnection,
  ConnectionInspection,
  StartRunInput,
} from "@yomni/contracts";
import type { ConnectionAdapter, RuntimePorts } from "../adapter";
import { probeCli } from "../transport/probe";
import { ClaudeChannel } from "../protocols/claude-channel";
import { ClaudeRuntime } from "../protocols/claude-runtime";
import { isRemotePath } from "@yomni/plugin-sdk/workspace-path";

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
  async inspect(connection: AgentConnection, workspace?: string): Promise<ConnectionInspection> {
    const remote = isRemotePath(workspace);
    let auth: { loggedIn?: boolean; email?: string };
    if (remote) {
      // The scoped SSH probe already checked authentication on this host.
      auth = { loggedIn: true };
    } else {
      const result = await probeCli(connection.executable, ["auth", "status"]);
      try {
        auth = JSON.parse(result.stdout);
        auth.loggedIn = result.code === 0 && auth.loggedIn === true;
      } catch {
        throw new Error(
          "CLI does not support Claude authentication inspection; check the executable and version",
        );
      }
    }
    const model = remote ? connection.models[0] : undefined;
    const channel = new ClaudeChannel(
      connection.executable,
      model ? ["--model", model] : [],
      workspace,
    );
    try {
      const initialized = await channel.initialize();
      return {
        connected: true,
        account: {
          state:
            auth.loggedIn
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
      await channel.waitForExit();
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
