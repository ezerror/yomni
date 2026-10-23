import type { PluginSchedulingApi } from "@modera/contracts";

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
> & {
  workspace?(
    owner: string,
    target: import("@modera/contracts").ScheduledRunTarget,
  ): Promise<import("@modera/contracts").ScheduledTaskWorkspace | undefined>;
  archiveWorkspace?(
    owner: string,
    target: import("@modera/contracts").ScheduledRunTarget,
  ): Promise<{ branch?: string }>;
  workspaceStatus?(
    owner: string,
    target: import("@modera/contracts").ScheduledRunTarget,
  ): ReturnType<NonNullable<PluginSchedulingApi["workspaceStatus"]>>;
  createWorkspaceBranch?(
    owner: string,
    target: import("@modera/contracts").ScheduledRunTarget,
    name: string,
  ): Promise<import("@modera/contracts").ScheduledTaskWorkspace>;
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
    target: import("@modera/contracts").ScheduledRunTarget,
    runId?: string,
    owner?: string,
  ): ReturnType<PluginSchedulingApi["inspect"]>;
};
