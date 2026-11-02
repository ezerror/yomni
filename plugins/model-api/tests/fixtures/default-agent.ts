import { createRequire } from "node:module";
import { resolve } from "node:path";
import { ResourceLifetime } from "@anypal/plugin-host";
import type {
  AgentRuntime,
  AgentRuntimeDependencies,
  ModelRequest,
  AgentEvent,
} from "@anypal/contracts/agent";
import type { PluginModule } from "@anypal/contracts/plugin";

/** Protocol integration against the independently built Agent provider. */
export class AgentLoop implements AgentRuntime {
  constructor(private readonly dependencies: AgentRuntimeDependencies) {}
  async *run(request: ModelRequest) {
    const require = createRequire(resolve("package.json"));
    const entry = require.resolve(resolve("../default-agent/dist/index.cjs"));
    delete require.cache[entry];
    const module = require(entry) as PluginModule;
    const contributions = await module.activate({
      lifetime: new ResourceLifetime(),
      pluginId: "pal.default-agent",
      storagePath: "",
      grantedPermissions: new Set(),
      signal: request.signal,
    });
    const source =
      contributions?.services?.["pal.default-agent.runtime"]?.methods.run
        ?.stream;
    if (!source) throw new Error("Built default Agent provider missing");
    for await (const event of source(
      { dependencies: this.dependencies, request },
      { caller: "test", signal: request.signal, depth: 1 },
    ))
      yield event as AgentEvent;
  }
}
