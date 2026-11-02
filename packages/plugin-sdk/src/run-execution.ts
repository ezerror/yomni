import type { ServiceCallScope, ServiceHandle } from "@anypal/contracts/plugin";
import {
  RUN_QUERY_METHODS,
  RUN_COMMAND_METHODS,
  RUN_CONTROL_METHODS,
  RUN_MANAGEMENT_METHODS,
  RUN_SCHEDULING_METHODS,
  RUN_OBSERVATION_METHODS,
  RUN_DELEGATION_METHODS,
  type RunExecutionOperations,
  type RunDelegationOperations,
  type RunEvent,
} from "@anypal/contracts/run-execution";
export * from "@anypal/contracts/run-execution";

export type RunExecutionClient = RunExecutionOperations & {
  readonly delegation: RunDelegationOperations;
  events(scope?: ServiceCallScope): AsyncIterableIterator<RunEvent>;
  withScope(scope: ServiceCallScope): RunExecutionClient;
};
export interface RunExecutionHandles {
  readonly query: ServiceHandle;
  readonly commands?: ServiceHandle;
  readonly control?: ServiceHandle;
  readonly management?: ServiceHandle;
  readonly scheduling?: ServiceHandle;
  readonly observations?: ServiceHandle;
  readonly delegation?: ServiceHandle;
}
/** Public service consumer. The execution graph is constructed only by the runs plugin activation. */
export function runExecutionClient(
  handles: RunExecutionHandles,
  scope?: ServiceCallScope,
): RunExecutionClient {
  const result: Record<string, unknown> = {};
  for (const [names, alias] of [
    [RUN_QUERY_METHODS, "query"],
    [RUN_COMMAND_METHODS, "commands"],
    [RUN_CONTROL_METHODS, "control"],
    [RUN_MANAGEMENT_METHODS, "management"],
    [RUN_SCHEDULING_METHODS, "scheduling"],
    [RUN_OBSERVATION_METHODS, "observations"],
  ] as const)
    for (const method of names)
      result[method] = (...args: unknown[]) => invoke(alias, method, args);
  function invoke(
    alias: keyof RunExecutionHandles,
    method: string,
    args: unknown[],
  ) {
    const handle = handles[alias];
    return handle
      ? handle.call(method, { args }, scope)
      : Promise.reject(
          new Error(
            "Enable the runs provider and connect the required operation service before continuing",
          ),
        );
  }
  result.delegation = Object.fromEntries(
    RUN_DELEGATION_METHODS.map((method) => [
      method,
      (...args: unknown[]) => invoke("delegation", method, args),
    ]),
  );
  result.events = (next?: ServiceCallScope) =>
    handles.query.subscribe("event", {
      ...scope,
      ...next,
    }) as AsyncIterableIterator<RunEvent>;
  result.withScope = (next: ServiceCallScope) =>
    runExecutionClient(handles, next);
  return result as unknown as RunExecutionClient;
}

/** Local convenience adapter. Only token/instructions DTOs cross the service boundary. */
export function runObservationGenerator(
  handle: ServiceHandle,
  token: string,
  scope?: ServiceCallScope,
): import("@anypal/contracts").ObservationGenerator {
  return async (instructions, signal, onUsage) => {
    const result = (await handle.call(
      "generate",
      { token, instructions },
      { ...scope, signal },
    )) as import("@anypal/contracts/run-execution").RunObservationGenerationResult;
    signal.throwIfAborted();
    if (result.usage) onUsage?.(result.usage);
    return result.text;
  };
}

/** Scheduling is an ordinary domain service; caller identity is supplied by the runtime. */
export function runSchedulingClient(
  handle: ServiceHandle,
  scope?: ServiceCallScope,
): import("@anypal/contracts/run-execution").RunSchedulingOperations {
  const invoke = (method: string, args: unknown[], signal?: AbortSignal) =>
    handle.call(method, { args }, { ...scope, ...(signal ? { signal } : {}) });
  const result: Record<string, unknown> = {};
  const methods = {
    options: "schedulingOptions",
    target: "scheduledTarget",
    prepare: "prepareScheduled",
    workspace: "scheduledTaskWorkspace",
    archiveWorkspace: "archiveScheduledWorkspace",
    workspaceStatus: "scheduledWorkspaceStatus",
    createWorkspaceBranch: "createScheduledWorkspaceBranch",
    inspect: "inspectScheduledTarget",
    capture: "captureScheduledTarget",
    stop: "stopScheduledRun",
    result: "scheduledRunResult",
    snapshot: "scheduledRunSnapshot",
  };
  for (const [name, method] of Object.entries(methods))
    result[name] = (...args: unknown[]) => invoke(method, args);
  result.capture = (context: import("@anypal/contracts").ToolContext) => {
    const {
      signal,
      reportProgress: _reportProgress,
      toolVersions: _toolVersions,
      ...data
    } = context;
    return handle.call(
      "captureScheduledTarget",
      { args: [data] },
      {
        ...scope,
        ...(context.projectId ? { projectId: context.projectId } : {}),
        ...(context.sessionId ? { sessionId: context.sessionId } : {}),
        ...(signal ? { signal } : {}),
      },
    );
  };
  async function start(method: string, args: unknown[], signal?: AbortSignal) {
    if (!signal) return invoke(method, args);
    signal.throwIfAborted();
    const target =
      args[0] as import("@anypal/contracts/run-execution").RunExecutionTarget;
    const lifetime = new AbortController();
    const terminal = handle.subscribe("terminal", {
      ...scope,
      sessionId: target.sessionId,
      signal: lifetime.signal,
    });
    const seen = new Set<string>();
    let runId: string | undefined;
    const { signal: _signal, ...stopScope } = scope ?? {};
    const abort = () => {
      if (runId)
        void handle
          .call("stopScheduledRun", { args: [target, runId] }, stopScope)
          .catch(() => {});
    };
    const reading = (async () => {
      try {
        for await (const raw of terminal) {
          const event =
            raw as import("@anypal/contracts/run-execution").RunScheduledTerminal;
          seen.add(event.runId);
          if (event.runId === runId) break;
        }
      } catch {
        // Provider shutdown already cancels its runs; this subscription owns no retry.
      } finally {
        signal.removeEventListener("abort", abort);
        lifetime.abort();
        try {
          await terminal.return?.();
        } catch {
          /* already revoked */
        }
      }
    })();
    signal.addEventListener("abort", abort, { once: true });
    try {
      const started = (await invoke(
        method,
        args,
        signal,
      )) as import("@anypal/contracts").StartedRun;
      runId = started.runId;
      if (signal.aborted) abort();
      if (seen.has(runId)) lifetime.abort();
      return started;
    } catch (error) {
      lifetime.abort();
      await reading;
      throw error;
    }
  }
  result.start = (
    target: unknown,
    prompt: string,
    signal: AbortSignal,
    options?: unknown,
  ) => start("startScheduledRun", [target, prompt, options], signal);
  result.startRole = (
    target: unknown,
    role: unknown,
    prompt: string,
    signal: AbortSignal,
    options?: unknown,
  ) => start("startScheduledRole", [target, role, prompt, options], signal);
  result.continueRole = (
    target: unknown,
    previousRunId: string,
    prompt: string,
    signal: AbortSignal,
  ) => start("continueScheduledRole", [target, previousRunId, prompt], signal);
  return result as unknown as import("@anypal/contracts/run-execution").RunSchedulingOperations;
}

export function runDelegationClient(
  handle: ServiceHandle,
  scope?: ServiceCallScope,
): RunDelegationOperations {
  return Object.fromEntries(
    RUN_DELEGATION_METHODS.map((method) => [
      method,
      (...args: unknown[]) => handle.call(method, { args }, scope),
    ]),
  ) as unknown as RunDelegationOperations;
}
