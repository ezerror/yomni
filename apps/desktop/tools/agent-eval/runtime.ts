import { pluginPath } from "../workspace-paths.mjs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { ResourceLifetime } from "@yomni/plugin-host";
import type {
  AgentEvent,
  AgentRuntime,
  AgentRuntimeDependencies,
  ModelRequest,
  PluginModule,
} from "@yomni/contracts";

/** Evaluation consumes the same independently built artifact as the desktop. */
export class AgentLoop implements AgentRuntime {
  constructor(private readonly dependencies: AgentRuntimeDependencies) {}
  async *run(request: ModelRequest): AsyncIterable<AgentEvent> {
    const require = createRequire(resolve("package.json"));
    const entry = require.resolve(pluginPath("default-agent/dist/index.cjs"));
    delete require.cache[entry];
    const module = require(entry) as PluginModule;
    const lifetime = new ResourceLifetime();
    const contributions = await module.activate({
      lifetime,
      pluginId: "yomni.default-agent",
      storagePath: "",
      grantedPermissions: new Set(),
      signal: request.signal,
    } as Parameters<PluginModule["activate"]>[0]);
    const stream =
      contributions?.services?.["yomni.default-agent.runtime"]?.methods.run
        ?.stream;
    if (!stream)
      throw new Error(
        "Build the default Agent plugin before running evaluation",
      );
    try {
      for await (const event of stream(
        { dependencies: this.dependencies, request },
        { caller: "evaluation", signal: request.signal, depth: 1 },
      ))
        yield event as AgentEvent;
    } finally {
      await lifetime.dispose();
    }
  }
}
