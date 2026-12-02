import type { PluginContext, ServiceCallScope } from "@yomni/contracts/plugin";
import { conversationWorkflowClient } from "@yomni/plugin-sdk/conversation-workflow";
import { WorkspaceResourceClient } from "@yomni/plugin-sdk/workspace-resources";
import type { AssistantServicePorts } from "./assistant-service";

/** Domain owners are consumed through declared services, including projectless chats. */
export function createAssistantPorts(
  host: PluginContext,
): AssistantServicePorts {
  const handle = (alias: string) => {
    const value = host.services?.[alias];
    if (!value)
      throw new Error(
        "Assistant services are unavailable. Enable the required plugins and try again.",
      );
    return value;
  };
  const workflow = (scope: ServiceCallScope = { signal: host.signal }) =>
    conversationWorkflowClient(
      { query: handle("workflowQuery"), write: handle("workflowWrite") },
      scope,
    );
  return {
    projects: {
      get: (id) =>
        handle("projects").call(
          "get",
          { id },
          { projectId: id, signal: host.signal },
        ),
    },
    resources: {
      async register(path, label) {
        const resource = await new WorkspaceResourceClient(
          handle("workspaceResources"),
        ).register({ path, label }, { signal: host.signal });
        return { resourceId: resource.id, path: resource.path };
      },
    },
    conversations: {
      get: (id) => workflow().get(id),
      getForDisplay: (id) => workflow().getForDisplay(id),
      list: () => workflow().catalog(),
      update: (id, patch) => workflow().update(id, patch),
      async create(projectId, binding) {
        const client = workflow({
          signal: host.signal,
          ...(projectId ? { projectId } : {}),
        });
        const created = await client.create(projectId, { hidden: true });
        return client.setWorkspaceBinding(created.id, projectId, binding);
      },
      bind: (id, projectId, binding) =>
        workflow({
          signal: host.signal,
          ...(projectId ? { projectId } : {}),
        }).setWorkspaceBinding(id, projectId, binding),
    },
  };
}
