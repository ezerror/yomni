import type { RunSnapshot } from "@anypal/contracts";
import type { ServiceCallScope } from "@anypal/contracts/plugin";
import type { RunExecutionClient } from "@anypal/plugin-sdk/run-execution";

/** Desktop navigation uses a route token; the domain owner stores an absent project relation. */
export interface DesktopRunClient
  extends Omit<RunExecutionClient, "list" | "withScope"> {
  list(): Promise<readonly RunSnapshot[]>;
  withScope(scope: ServiceCallScope): DesktopRunClient;
}
const project = (value: string | undefined) =>
  value === "independent" ? undefined : value;
const inputProject = <T extends { readonly projectId?: string | undefined }>(
  value: T,
): T => {
  const { projectId, ...rest } = value;
  const selected = project(projectId);
  return { ...rest, ...(selected ? { projectId: selected } : {}) } as T;
};
export function desktopRunClient(client: RunExecutionClient): DesktopRunClient {
  return {
    ...client,
    list: async () =>
      (await client.list()).map((value) => ({
        ...value,
        projectId: value.projectId ?? "independent",
      })),
    start: (input) => client.start(inputProject(input)),
    retryQueued: (input) => client.retryQueued(inputProject(input)),
    interruptWithQueued: (input) =>
      client.interruptWithQueued(inputProject(input)),
    enqueue: (input) => client.enqueue(inputProject(input)),
    steerQueued: (input) => client.steerQueued(inputProject(input)),
    deleteMessageTurn: (id, projectId, messageId, revision) =>
      client.deleteMessageTurn(id, project(projectId), messageId, revision),
    bindScheduledSource: (id, source) =>
      client.bindScheduledSource(id, inputProject(source)),
    withScope: (scope) =>
      desktopRunClient(client.withScope(inputProject(scope))),
  };
}
