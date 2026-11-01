import type { ConversationWorkspace, SessionId } from "@anypal/contracts";
import type { ConversationService } from "./conversation-service";
import type { ProjectAccess as ProjectService } from "../projects/project-client";
import { HostError } from "../infrastructure/host-error";

/** Validates application navigation without creating a virtual project record. */
export function conversationScope(
  projects: Pick<ProjectService, "get">,
  id: string,
): string {
  return id === "independent" ? id : projects.get(id).id;
}

/** Read the same host-bound directory sources used by run startup, without creating directories. */
export async function conversationWorkspace(
  projects: Pick<ProjectService, "get">,
  conversations: Pick<ConversationService, "get" | "workspaceSession"> &
    Partial<Pick<ConversationService, "resolveWorkspaceResource">>,
  projectId: string,
  sessionId?: string,
): Promise<ConversationWorkspace> {
  // Independent is an application navigation scope, never a project record.
  const project =
    projectId === "independent" ? undefined : projects.get(projectId);
  if (!sessionId) {
    const path = project?.path;
    return {
      projectId,
      source: projectId === "independent" ? "session" : "project",
      ...(path ? { path } : {}),
    };
  }
  const conversation = await conversations.get(sessionId as SessionId);
  if (!conversation || conversation.projectId !== projectId)
    throw new HostError(
      "NOT_FOUND",
      "conversation-workspace",
      "Conversation workspace unavailable in this project",
      false,
    );
  const task = conversation.scheduledSource?.workspace;
  let binding = conversation.workspaceBinding;
  if (!task && !binding && conversation.delegationSource) {
    const parent = await conversations.get(
      conversation.delegationSource.parentSessionId,
    );
    if (!parent || parent.projectId !== projectId)
      throw new Error("Parent workspace is unavailable");
    binding = parent.workspaceBinding;
  }
  if (!task && binding && !conversations.resolveWorkspaceResource)
    throw new Error("Workspace resource resolver unavailable");
  const boundPath =
    !task && binding
      ? await conversations.resolveWorkspaceResource!(
          projectId,
          binding.resourceId,
          binding.path,
        )
      : undefined;
  const path = task?.released
    ? undefined
    : (task?.path ?? boundPath ?? project?.path);
  const current = await conversations.get(sessionId as SessionId);
  if (!current || current.projectId !== projectId)
    throw new HostError(
      "INVALID_STATE",
      "conversation-workspace",
      "Conversation workspace changed",
      false,
    );
  return {
    projectId,
    sessionId,
    source: task
      ? "task"
      : binding
        ? "resource"
        : projectId === "independent"
          ? "session"
          : "project",
    ...(binding && !task ? { resourceId: binding.resourceId } : {}),
    ...(path ? { path } : {}),
  };
}
