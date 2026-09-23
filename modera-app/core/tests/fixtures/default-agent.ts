import { pluginPath } from "../../tools/workspace-paths.mjs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type {
  AgentEvent,
  AgentRuntimeFactory,
  AgentRuntime,
  PluginModule,
} from "@modera/contracts";
import { RunService as HostRunService } from "../../apps/desktop/src/main/services/run-service";

// Product host tests exercise the actual independently built artifact, never a kernel fallback.
export const defaultAgentFactory: AgentRuntimeFactory = (dependencies) => ({
  async *run(request) {
    const module = createRequire(resolve("package.json"))(
      pluginPath("default-agent/dist/index.cjs"),
    ) as PluginModule;
    const contributions = await module.activate({
      pluginId: "modera.default-agent",
      storagePath: "",
      grantedPermissions: new Set(),
      signal: request.signal,
    } as Parameters<PluginModule["activate"]>[0]);
    const source =
      contributions?.services?.["modera.default-agent.runtime"]?.methods.run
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
    private readonly dependencies: import("@modera/contracts").AgentRuntimeDependencies,
  ) {}
  run(request: import("@modera/contracts").ModelRequest) {
    return defaultAgentFactory(this.dependencies).run(request);
  }
}
export async function modelMessages(
  messages: readonly import("@modera/contracts").ChatMessage[],
) {
  let captured: readonly import("@modera/contracts").ChatMessage[] = [];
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
    sessionId: "probe" as import("@modera/contracts").SessionId,
    runId: "probe" as import("@modera/contracts").RunId,
    signal: new AbortController().signal,
  })) {
    /* drain */
  }
  return captured;
}
