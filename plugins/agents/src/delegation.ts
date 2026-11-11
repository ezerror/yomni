import type { PluginContext, ToolContext } from "@yomni/contracts";
import {
  runDelegationClient,
  type RunExecutionContext,
} from "@yomni/plugin-sdk/run-execution";

export function delegation(host: PluginContext, context: ToolContext) {
  const handle = host.services?.delegation;
  if (!handle)
    throw new Error(
      "Enable and connect a run delegation provider before using team tasks",
    );
  return runDelegationClient(handle, {
    ...(context.projectId === undefined
      ? {}
      : { projectId: context.projectId }),
    ...(context.sessionId ? { sessionId: context.sessionId } : {}),
    signal: context.signal,
  });
}

export function executionContext(context: ToolContext): RunExecutionContext {
  const {
    signal: _signal,
    reportProgress: _progress,
    toolVersions: _versions,
    ...data
  } = context;
  return data;
}
