import type { ConversationWorkspace, SessionId } from "@anypal/contracts";
import type { ConversationService } from "./conversation-service";
import type { ProjectService } from "../projects/project-service";
import { HostError } from "../infrastructure/host-error";

/** Read the same host-bound directory sources used by run startup, without creating directories. */
export async function conversationWorkspace(
  projects: Pick<ProjectService, "get" | "workspacePath">,
  conversations: Pick<ConversationService, "get" | "workspaceSession"> &
    Partial<Pick<ConversationService, "resolveWorkspaceResource">>,
  projectId: string,
  sessionId?: string,
): Promise<ConversationWorkspace> {
  projects.get(projectId);
  if (!sessionId) {
    const path = projects.workspacePath(projectId);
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
  const workspaceSession = projectId === "independent"
    ? await conversations.workspaceSession(sessionId, projectId)
    : sessionId;
  if (!task && conversation.workspaceBinding && !conversations.resolveWorkspaceResource)
    throw new Error("Workspace resource resolver unavailable");
  const boundPath = !task && conversation.workspaceBinding
    ? await conversations.resolveWorkspaceResource!(
        projectId, conversation.workspaceBinding.resourceId, conversation.workspaceBinding.path,
      )
    : undefined;
  const path = task?.released
    ? undefined
    : (task?.path ?? boundPath ?? projects.workspacePath(projectId, workspaceSession));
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
    source: task ? "task" : conversation.workspaceBinding ? "resource" : projectId === "independent" ? "session" : "project",
    ...(conversation.workspaceBinding && !task ? { resourceId: conversation.workspaceBinding.resourceId } : {}),
    ...(path ? { path } : {}),
  };
}
