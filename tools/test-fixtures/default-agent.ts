import { ResourceLifetime } from "@yomni/plugin-host";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type {
  AgentEvent,
  AgentRuntimeFactory,
  AgentRuntime,
  PluginModule,
} from "@yomni/contracts";

// Product host tests exercise the actual independently built artifact, never a kernel fallback.
export const defaultAgentFactory: AgentRuntimeFactory = (dependencies) => ({
  async *run(request) {
    const require = createRequire(resolve("package.json"));
    const entry = require.resolve(
      resolve(
        process.env.YOMNI_PLUGINS_DIR ??
          process.env.YOMNI_PLUGINS_DIR ??
          "../../plugins",
        "default-agent/dist/index.cjs",
      ),
    );
    delete require.cache[entry];
    const module = require(entry) as PluginModule;
    const contributions = await module.activate({
      lifetime: new ResourceLifetime(),
      pluginId: "yomni.default-agent",
      storagePath: "",
      grantedPermissions: new Set(),
      signal: request.signal,
    } as Parameters<PluginModule["activate"]>[0]);
    const source =
      contributions?.services?.["yomni.default-agent.runtime"]?.methods.run
        ?.stream;
    if (!source) throw new Error("Built default Agent provider missing");
    for await (const event of source(
      { dependencies, request },
      { caller: "host", signal: request.signal, depth: 1 },
    ))
      yield event as AgentEvent;
  },
});

export class AgentLoop implements AgentRuntime {
  constructor(
    private readonly dependencies: import("@yomni/contracts").AgentRuntimeDependencies,
  ) {}
  run(request: import("@yomni/contracts").ModelRequest) {
    return defaultAgentFactory(this.dependencies).run(request);
  }
}
export async function modelMessages(
  messages: readonly import("@yomni/contracts").ChatMessage[],
) {
  let captured: readonly import("@yomni/contracts").ChatMessage[] = [];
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
    sessionId: "probe" as import("@yomni/contracts").SessionId,
    runId: "probe" as import("@yomni/contracts").RunId,
    signal: new AbortController().signal,
  })) {
    /* drain */
  }
  return captured;
}
