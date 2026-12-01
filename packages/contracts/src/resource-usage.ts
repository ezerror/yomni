export const PLATFORM_RESOURCE_USAGE_CONTRACT = {
  contract: "yomni.platform.resource-usage",
  apiVersion: 1,
  transport: "clone",
} as const;
export const PLATFORM_RESOURCE_USAGE_READ =
  "yomni.platform.resource-usage.read";

/** A live resource owned by the application. Missing measurements are unknown. */
export interface ResourceProcessUsage {
  readonly id: string;
  readonly kind: "application" | "terminal" | "agent" | "process";
  readonly label?: string;
  readonly cpuPercent?: number;
  readonly memoryBytes?: number;
  readonly owner?: string;
  readonly projectId?: string;
  readonly sessionId?: string;
  readonly workspacePath?: string;
  readonly remote?: boolean;
  readonly terminalId?: string;
  readonly terminalPanelId?: string;
  readonly terminalPanelResource?: string;
  readonly terminalPanelProjectId?: string;
  readonly terminalPanelSessionId?: string;
}

export interface ResourceUsageSnapshot {
  readonly sampledAt: number;
  readonly application: ResourceProcessUsage;
  readonly processes: readonly ResourceProcessUsage[];
  readonly memoryMetric?: "working-set";
  /** Measured byte counts in chronological order; unknown samples are omitted. */
  readonly history?: ResourceMemoryHistory;
}

export interface ResourceMemoryHistory {
  readonly application: readonly number[];
  readonly workspaces: readonly ResourceWorkspaceMemoryHistory[];
}

export interface ResourceWorkspaceMemoryHistory
  extends Pick<ResourceProcessUsage, "projectId" | "workspacePath"> {
  readonly memoryBytes: readonly number[];
}

export function resourceWorkspaceKey(
  workspace: Pick<ResourceProcessUsage, "projectId" | "workspacePath">,
): string {
  return JSON.stringify([workspace.projectId, workspace.workspacePath]);
}

/** Resource owners expose a process ledger; the native sampler verifies local ancestry. */
export const RESOURCE_PROCESS_INVENTORY_CONTRACT = {
  contract: "yomni.resources.process-inventory",
  apiVersion: 1,
  transport: "clone",
} as const;
export const RESOURCE_PROCESS_INVENTORY_READ =
  "yomni.resources.process-inventory.read";

export interface ResourceProcessEntry
  extends Omit<ResourceProcessUsage, "cpuPercent" | "memoryBytes"> {
  readonly pid?: number;
  readonly pids?: readonly number[];
  /** OS enumeration may omit detached host-owned PTYs; reported plugin PIDs must be descendants. */
  readonly hostOwned?: boolean;
}
