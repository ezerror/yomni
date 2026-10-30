import type {
  Conversation,
  ConversationSummary,
  PluginContext,
  ProjectSnapshot,
  SessionId,
} from "@anypal/contracts";
import type {
  AssistantService,
  AssistantServicePorts,
} from "./assistant-service";

/** All domain access uses the same declared public services available to external plugins. */
export function createAssistantPorts(
  host: PluginContext,
  _service: () => AssistantService,
): AssistantServicePorts {
  const call = async <T>(
    alias: string,
    method: string,
    input: unknown,
    projectId?: string,
  ): Promise<T> => {
    const handle = host.services?.[alias];
    if (!handle)
      throw new Error(
        "Assistant services are unavailable. Re-enable the required plugins and try again.",
      );
    return (await handle.call(method, input, {
      signal: host.signal,
      ...(projectId ? { projectId } : {}),
    })) as T;
  };
  const get = (id: SessionId) =>
    call<Conversation | null>("conversations", "get", { id });
  return {
    projects: { get: (id) => call("projects", "get", { id }, id) },
    conversations: {
      get,
      async create(projectId, binding) {
        const created = await call<{ sessionId: SessionId }>(
          "workspaceBindings",
          "createConversation",
          { projectId, resource: binding },
          projectId,
        );
        const found = await get(created.sessionId);
        if (!found)
          throw new Error(
            "The new chat is unavailable. Try creating another chat.",
          );
        return found;
      },
      async list() {
        const snapshot = await call<ProjectSnapshot>("projects", "list", {});
        const projects = [
          ...new Set([
            "independent",
            ...snapshot.items.map((project) => project.id),
          ]),
        ];
        return (
          await Promise.all(
            projects.map((projectId) =>
              call<ConversationSummary[]>(
                "conversations",
                "list",
                { projectId },
                projectId,
              ),
            ),
          )
        ).flat();
      },
      update: (id, patch) =>
        call<Conversation>("conversationOperations", "update", { id, patch }),
      async bind(id, projectId, binding) {
        await call(
          "workspaceBindings",
          "bind",
          { projectId, sessionId: id, resource: binding },
          projectId,
        );
        const found = await get(id);
        if (!found)
          throw new Error(
            "This chat is unavailable. Start a new chat and try again.",
          );
        return found;
      },
    },
  };
}
