import { pluginPath } from "../workspace-paths.mjs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type {
  AgentEvent,
  AgentRuntime,
  AgentRuntimeDependencies,
  ModelRequest,
  PluginModule,
} from "@modera/contracts";

/** Evaluation consumes the same independently built artifact as the desktop. */
export class AgentLoop implements AgentRuntime {
  constructor(private readonly dependencies: AgentRuntimeDependencies) {}
  async *run(request: ModelRequest): AsyncIterable<AgentEvent> {
    const module = createRequire(resolve("package.json"))(
      pluginPath("default-agent/dist/index.cjs"),
    ) as PluginModule;
    const contributions = await module.activate({
      pluginId: "modera.default-agent",
      storagePath: "",
      grantedPermissions: new Set(),
      signal: request.signal,
    } as Parameters<PluginModule["activate"]>[0]);
    const stream =
      contributions?.services?.["modera.default-agent.runtime"]?.methods.run
        ?.stream;
    if (!stream)
      throw new Error(
        "Build the default Agent plugin before running evaluation",
      );
    for await (const event of stream(
      { dependencies: this.dependencies, request },
      { caller: "evaluation", signal: request.signal, depth: 1 },
    ))
      yield event as AgentEvent;
  }
}
