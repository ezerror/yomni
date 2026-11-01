import { ResourceLifetime } from "@anypal/plugin-host";
import { pluginPath } from "../../tools/workspace-paths.mjs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type {
  AgentEvent,
  AgentRuntimeFactory,
  AgentRuntime,
  PluginModule,
} from "@anypal/contracts";
import { RunService as HostRunService } from "../../src/main/services/run-service";

// Product host tests exercise the actual independently built artifact, never a kernel fallback.
export const defaultAgentFactory: AgentRuntimeFactory = (dependencies) => ({
  async *run(request) {
    const require = createRequire(resolve("package.json"));
    const entry = require.resolve(pluginPath("default-agent/dist/index.cjs"));
    delete require.cache[entry];
    const module = require(entry) as PluginModule;
    const contributions = await module.activate({
      lifetime: new ResourceLifetime(),
      pluginId: "pal.default-agent",
      storagePath: "",
      grantedPermissions: new Set(),
      signal: request.signal,
    } as Parameters<PluginModule["activate"]>[0]);
    const source =
      contributions?.services?.["pal.default-agent.runtime"]?.methods.run
        ?.stream;
    if (!source) throw new Error("Built default Agent provider missing");
    for await (const event of source(
      { dependencies, request },
      { caller: "host", signal: request.signal, depth: 1 },
    ))
      yield event as AgentEvent;
  },
});

export class RunService extends HostRunService {
  constructor(...args: ConstructorParameters<typeof HostRunService>) {
    args[12] ??= defaultAgentFactory;
    super(...args);
  }
}

export class AgentLoop implements AgentRuntime {
  constructor(
    private readonly dependencies: import("@anypal/contracts").AgentRuntimeDependencies,
  ) {}
  run(request: import("@anypal/contracts").ModelRequest) {
    return defaultAgentFactory(this.dependencies).run(request);
  }
}
export async function modelMessages(
  messages: readonly import("@anypal/contracts").ChatMessage[],
) {
  let captured: readonly import("@anypal/contracts").ChatMessage[] = [];
  for await (const event of defaultAgentFactory({
    model: {
      async *stream(request) {
        captured = request.messages;
        yield { type: "completed" };
      },
    },
  }).run({
    messages,
    tools: [],
    sessionId: "probe" as import("@anypal/contracts").SessionId,
    runId: "probe" as import("@anypal/contracts").RunId,
    signal: new AbortController().signal,
  })) {
    /* drain */
  }
  return captured;
}
