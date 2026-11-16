import type { PluginSource } from "@yomni/plugin-host";
import type {
  RunSchedulingOperations,
  RunExecutionTarget,
} from "@yomni/contracts/run-execution";
import { RUN_EXECUTION_SCHEDULING } from "@yomni/contracts/run-execution";
import type {
  ServiceCallContext,
  PluginServiceMethod,
} from "@yomni/contracts/plugin";

/** Ordinary RPC double for consumers; execution/model evidence remains owned by each test's real provider. */
export function runSchedulingProtocol(
  operations: Partial<RunSchedulingOperations>,
  onCall?: (operation: string, context: ServiceCallContext) => void,
): PluginSource {
  const listeners = new Set<{
    emit(value: unknown): void;
    context: ServiceCallContext;
  }>();
  const names = {
    schedulingOptions: "options",
    scheduledTarget: "target",
    prepareScheduled: "prepare",
    captureScheduledTarget: "capture",
    inspectScheduledTarget: "inspect",
    startScheduledRun: "start",
    scheduledRunSnapshot: "snapshot",
    scheduledRunResult: "result",
    stopScheduledRun: "stop",
    scheduledTaskWorkspace: "workspace",
    archiveScheduledWorkspace: "archiveWorkspace",
    scheduledWorkspaceStatus: "workspaceStatus",
    createScheduledWorkspaceBranch: "createWorkspaceBranch",
  } as const;
  const methods: Record<string, PluginServiceMethod> = Object.fromEntries(
    Object.entries(names).map(([method, name]) => [
      method,
      {
        requiredPermissions: ["yomni.runs.schedule"],
        timeoutMs: 120_000,
        async call(input: unknown, context: ServiceCallContext) {
          onCall?.(name, context);
          const args = (input as { args: unknown[] }).args;
          const operation = operations[name] as
            | ((...args: unknown[]) => unknown)
            | undefined;
          if (!operation)
            throw new Error(
              `Configure the scheduling protocol operation: ${name}`,
            );
          if (name !== "start") return operation(...args);
          const target = args[0] as RunExecutionTarget;
          const started = await operations.start!(
            target,
            args[1] as string,
            context.ownerSignal ?? context.signal,
            args[2] as never,
          );
          const snapshot = await operations.snapshot?.(target, started.runId);
          if (
            snapshot &&
            ["completed", "cancelled", "failed"].includes(snapshot.outcome)
          )
            for (const listener of listeners)
              if (
                listener.context.caller === context.caller &&
                listener.context.sessionId === target.sessionId
              )
                listener.emit({
                  runId: started.runId,
                  status: snapshot.outcome,
                });
          return started;
        },
      },
    ]),
  );
  return {
    manifest: {
      id: "example.scheduling",
      name: "Scheduling protocol",
      version: "1",
      apiVersion: 1,
      main: "test",
      declarations: {},
      permissions: ["yomni.runs.schedule"],
      provides: { "example.scheduling.runs": RUN_EXECUTION_SCHEDULING },
    },
    load: async () => ({
      activate: async () => ({
        services: {
          "example.scheduling.runs": {
            ...RUN_EXECUTION_SCHEDULING,
            methods,
            events: {
              terminal: {
                requiredPermissions: ["yomni.runs.schedule"],
                subscribe(emit, context) {
                  const listener = { emit, context };
                  listeners.add(listener);
                  return () => listeners.delete(listener);
                },
              },
            },
          },
        },
      }),
    }),
  };
}
