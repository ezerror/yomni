import { searchConversations } from "./conversation-search";
import type { ConversationPatch, SessionId } from "@anypal/contracts";
import { workbenchServices } from "../services";
import { domainProjectId } from "./project-scope";

export const conversationApi = {
  list: (projectId?: string) =>
    workbenchServices().conversations.list(domainProjectId(projectId)),
  search: (projectIds: readonly string[], query: string) =>
    searchConversations(
      workbenchServices().conversations,
      workbenchServices().history,
      [...new Set(projectIds.map(domainProjectId))],
      query,
    ),
  create: (projectId?: string, options?: { hidden?: boolean }) =>
    workbenchServices().conversations.create(
      domainProjectId(projectId),
      options,
    ),
  get: (id: SessionId) => workbenchServices().conversations.get(id),
  update: (id: SessionId, patch: ConversationPatch) =>
    workbenchServices().conversations.update(id, patch),
  delete: (id: SessionId, forgetDerivedData = false) =>
    workbenchServices().conversations.delete(id, {
      owners: [],
      forgetDerivedData,
    }),
};
