import type { PluginContext } from "@anypal/contracts/plugin";
import type { RunSchedulingOperations } from "@anypal/contracts/run-execution";
import { runSchedulingClient } from "@anypal/plugin-sdk/run-execution";

export type WorkflowScheduling = Partial<RunSchedulingOperations>;
export function workflowScheduling(host: PluginContext): WorkflowScheduling {
  const handle = host.services?.runScheduling;
  if (!handle)
    throw new Error(
      "Enable and connect the runs scheduling service before running workflows",
    );
  return runSchedulingClient(handle, { signal: host.signal });
}
