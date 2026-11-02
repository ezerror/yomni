import type { PluginSchedulingApi } from "@anypal/contracts";

/** Internal desktop assembly port. Callers supply the host-resolved resource owner. */
export type ScheduledRunHostApi = Omit<
  PluginSchedulingApi,
  | "startRole"
  | "continueRole"
  | "stop"
  | "result"
  | "snapshot"
  | "inspect"
  | "workspace"
  | "archiveWorkspace"
  | "workspaceStatus"
  | "createWorkspaceBranch"
  | "start"
> & {
  /** Keeps the public executor option intact while binding the actual task owner. */
  start(
    owner: string,
    ...args: Parameters<PluginSchedulingApi["start"]>
  ): ReturnType<PluginSchedulingApi["start"]>;
  workspace?(
    owner: string,
    target: import("@anypal/contracts").ScheduledRunTarget,
  ): Promise<import("@anypal/contracts").ScheduledTaskWorkspace | undefined>;
  archiveWorkspace?(
    owner: string,
    target: import("@anypal/contracts").ScheduledRunTarget,
  ): Promise<{ branch?: string }>;
  workspaceStatus?(
    owner: string,
    target: import("@anypal/contracts").ScheduledRunTarget,
  ): ReturnType<NonNullable<PluginSchedulingApi["workspaceStatus"]>>;
  createWorkspaceBranch?(
    owner: string,
    target: import("@anypal/contracts").ScheduledRunTarget,
    name: string,
  ): Promise<import("@anypal/contracts").ScheduledTaskWorkspace>;
  snapshot?(
    owner: string,
    ...args: Parameters<NonNullable<PluginSchedulingApi["snapshot"]>>
  ): ReturnType<NonNullable<PluginSchedulingApi["snapshot"]>>;
  startRole?(
    owner: string,
    ...args: Parameters<NonNullable<PluginSchedulingApi["startRole"]>>
  ): ReturnType<NonNullable<PluginSchedulingApi["startRole"]>>;
  continueRole?(
    owner: string,
    ...args: Parameters<NonNullable<PluginSchedulingApi["continueRole"]>>
  ): ReturnType<NonNullable<PluginSchedulingApi["continueRole"]>>;
  stop?(
    owner: string,
    ...args: Parameters<NonNullable<PluginSchedulingApi["stop"]>>
  ): ReturnType<NonNullable<PluginSchedulingApi["stop"]>>;
  result?(
    owner: string,
    ...args: Parameters<NonNullable<PluginSchedulingApi["result"]>>
  ): ReturnType<NonNullable<PluginSchedulingApi["result"]>>;
  inspect(
    target: import("@anypal/contracts").ScheduledRunTarget,
    runId?: string,
    owner?: string,
  ): ReturnType<PluginSchedulingApi["inspect"]>;
};
