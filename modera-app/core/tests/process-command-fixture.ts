import { CommandRegistry } from "../packages/plugin-host/src/command-registry";
import { PermissionRegistry } from "../packages/plugin-host/src/permission-registry";
import { ProcessCommandService } from "../apps/desktop/src/main/processes/process-command-service";
import type { PluginContext } from "@modera/contracts";

/** Actual host resource service for built-plugin integration tests. */
export function processCommandFixture(
  signal: AbortSignal,
  owner = "pal.terminal",
) {
  const registry = new CommandRegistry(
    () => !signal.aborted,
    () => ["pal.process.spawn"],
    () => signal,
  );
  const runtime = {
    commands: registry,
    permissions: new PermissionRegistry(),
    scopeSignal: () => signal,
  };
  const processes = new ProcessCommandService(runtime as never, () => signal);
  processes.register();
  const api: Pick<PluginContext, "command" | "processPort"> = {
    command: (context) => {
      context ??= registry.currentContext();
      if (!context) throw new Error("No invoking operation");
      const current = context;
      return {
        execute: (id, input) =>
          registry.executeBound(
            owner,
            id,
            input,
            current,
            registry.authority(current)?.request ?? {
              id: owner,
              sessionId: current.sessionId,
              locale: "en",
            },
            [id],
            0,
            registry.authority(current)?.permissionBudget,
            registry.authority(current),
          ),
      };
    },
    processPort: (context, id) => processes.port(owner, id, context),
  };
  return { registry, processes, api };
}
