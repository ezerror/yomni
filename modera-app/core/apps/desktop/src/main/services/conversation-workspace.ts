import type { ConversationWorkspace, SessionId } from "@modera/contracts";
import type { ConversationService } from "./conversation-service";
import type { ProjectService } from "../projects/project-service";
import { HostError } from "../infrastructure/host-error";

/** Read the same host-bound directory sources used by run startup, without creating directories. */
export async function conversationWorkspace(
  projects: Pick<ProjectService, "get" | "workspacePath">,
  conversations: Pick<
    ConversationService,
    "get" | "workspaceSession" | "scheduledWorkspace"
  >,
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
  const task = await conversations.scheduledWorkspace(sessionId, projectId);
  const workspaceSession = await conversations.workspaceSession(
    sessionId,
    projectId,
  );
  const path = task?.released
    ? undefined
    : (task?.path ?? projects.workspacePath(projectId, workspaceSession));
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
    source: task ? "task" : projectId === "independent" ? "session" : "project",
    ...(path ? { path } : {}),
  };
}
