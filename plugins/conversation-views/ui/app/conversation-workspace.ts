import type { ConversationWorkspace, SessionId } from "@yomni/contracts";
import { applicationServices } from "@yomni/plugin-sdk/application-clients";
import { domainProjectId } from "./project-scope";

/** Compose display location from public domain projections; no directory is created by reading it. */
export async function conversationWorkspace(
  viewProject?: string,
  sessionId?: string,
): Promise<ConversationWorkspace> {
  const projectId = domainProjectId(viewProject);
  const identity = {
    ...(projectId ? { projectId } : {}),
    ...(sessionId ? { sessionId } : {}),
  };
  const conversation = sessionId
    ? await applicationServices().conversations.getForDisplay(sessionId as SessionId)
    : undefined;
  if (sessionId && (!conversation || conversation.projectId !== projectId))
    throw new Error("Reopen the conversation to read its current workspace.");
  if (conversation?.workspaceBinding)
    return { ...identity, ...conversation.workspaceBinding, source: "session" };
  const scheduled = conversation?.scheduledSource?.workspace;
  if (scheduled) return { ...identity, ...scheduled, source: "task" };
  if (projectId) {
    const project = await applicationServices().projects.get(projectId);
    return {
      ...identity,
      resourceId: project.resourceId,
      path: project.path,
      source: "project",
    };
  }
  return { ...identity, source: "session" };
}
