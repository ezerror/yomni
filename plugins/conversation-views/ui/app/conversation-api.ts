import type {
  ConversationPatch,
  ConversationSearchResult,
  SessionId,
} from "@yomni/contracts";
import { applicationPlatform } from "@yomni/plugin-sdk/application";
import { applicationServices } from "@yomni/plugin-sdk/application-clients";
import { createFrontendServiceHandle } from "@yomni/plugin-sdk/frontend-services";
import {
  CONVERSATION_SEARCH_MESSAGE_LIMIT,
  CONVERSATION_SEARCH_PROJECT_LIMIT,
  CONVERSATION_SEARCH_RESULT_LIMIT,
} from "../../shared/search-limits";
import { domainProjectId } from "./project-scope";

async function search(
  projectIds: readonly string[],
  query: string,
  signal: AbortSignal,
) {
  const ids = [...new Set(projectIds.map(domainProjectId))];
  const catalog = createFrontendServiceHandle(
    applicationPlatform().services,
    "conversationCatalog",
  );
  const batches = [];
  for (
    let start = 0;
    start < ids.length;
    start += CONVERSATION_SEARCH_PROJECT_LIMIT
  ) {
    batches.push(
      catalog.call(
        "search",
        {
          projectIds: ids.slice(
            start,
            start + CONVERSATION_SEARCH_PROJECT_LIMIT,
          ),
          query,
          messagesPerConversation: CONVERSATION_SEARCH_MESSAGE_LIMIT,
        },
        { signal },
      ) as Promise<readonly ConversationSearchResult[]>,
    );
  }
  const results = (await Promise.all(batches)).flat();
  if (batches.length > 1)
    results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return results.slice(0, CONVERSATION_SEARCH_RESULT_LIMIT);
}

export const conversationApi = {
  list: (projectId?: string) =>
    applicationServices().conversations.list(domainProjectId(projectId)),
  search,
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
