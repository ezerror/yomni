import { searchConversations } from "./conversation-search";
import type { ConversationPatch, SessionId } from "@anypal/contracts";
import { applicationServices } from "@anypal/plugin-sdk/application-clients";
import { domainProjectId } from "./project-scope";

export const conversationApi = {
  list: (projectId?: string) =>
    applicationServices().conversations.list(domainProjectId(projectId)),
  search: (projectIds: readonly string[], query: string) =>
    searchConversations(
      applicationServices().conversations,
      applicationServices().history,
      [...new Set(projectIds.map(domainProjectId))],
      query,
    ),
  create: (projectId?: string, options?: { hidden?: boolean }) =>
    applicationServices().conversations.create(
      domainProjectId(projectId),
      options,
    ),
  get: (id: SessionId) => applicationServices().conversations.get(id),
  update: (id: SessionId, patch: ConversationPatch) =>
    applicationServices().conversations.update(id, patch),
  delete: (id: SessionId, forgetDerivedData = false) =>
    applicationServices().conversations.delete(id, {
      owners: [],
      forgetDerivedData,
    }),
};
