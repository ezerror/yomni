import { CommandRegistry } from "../../../packages/plugin-host/src/command-registry";
import { PermissionRegistry } from "../../../packages/plugin-host/src/permission-registry";
import { ProcessCommandService } from "../src/main/processes/process-command-service";
import type { DesktopPluginContext } from "@yomni/contracts/desktop-entry";

/** Actual host resource service for built-plugin integration tests. */
export function processCommandFixture(
  signal: AbortSignal,
  owner = "yomni.terminal",
  start?: ConstructorParameters<typeof ProcessCommandService>[2],
  retention?: ConstructorParameters<typeof ProcessCommandService>[5],
  diagnostics?: ConstructorParameters<typeof ProcessCommandService>[6],
  bindingValid?: ConstructorParameters<typeof ProcessCommandService>[3],
) {
  const registry = new CommandRegistry(
    () => !signal.aborted,
    () => ["yomni.process.spawn"],
    () => signal,
  );
  const runtime = {
    commands: registry,
    permissions: new PermissionRegistry(),
    lifetime: () => ({ signal: signal }),
    executionSignal: () => signal,
  };
  const processes = new ProcessCommandService(
    runtime as never,
    () => signal,
    start,
    bindingValid,
    undefined,
    retention,
    diagnostics,
  );
  processes.register();
  const api: Pick<DesktopPluginContext, "command" | "processPort"> = {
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
