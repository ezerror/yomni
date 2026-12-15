import type {
  ConversationPatch,
  ConversationSearchResult,
  ConversationUserMessageSearchInput,
  ConversationUserMessageSearchPage,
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
  catalog: () => applicationServices().conversations.catalog(),
  list: (projectId?: string) =>
    applicationServices().conversations.list(domainProjectId(projectId)),
  search,
  async searchUserMessages(
    sessionId: string,
    projectId: string | undefined,
    query: string,
    offset = 0,
    signal?: AbortSignal,
  ): Promise<ConversationUserMessageSearchPage> {
    const project = domainProjectId(projectId);
    return (await createFrontendServiceHandle(
      applicationPlatform().services,
      "conversationCatalog",
    ).call(
      "searchUserMessages",
      { sessionId, query, offset } satisfies ConversationUserMessageSearchInput,
      { sessionId, projectId: project, ...(signal ? { signal } : {}) },
    )) as ConversationUserMessageSearchPage;
  },
  create: (
    projectId?: string,
    options?: { hidden?: boolean; launchAgentId?: string },
  ) =>
    applicationServices().conversations.create(
      domainProjectId(projectId),
      options,
    ),
  get: (id: SessionId, signal?: AbortSignal) => {
    const conversations = applicationServices().conversations;
    return (signal ? conversations.withScope({ signal }) : conversations)
      .getForDisplay(id);
  },
  readToolOutput: (
    id: SessionId,
    messageId: string,
    offset: number,
    signal: AbortSignal,
  ) =>
    applicationServices().conversations
      .withScope({ signal })
      .readToolOutput(id, messageId, offset),
  update: (id: SessionId, patch: ConversationPatch) =>
    applicationServices().conversations.update(id, patch),
  delete: (id: SessionId, forgetDerivedData = false) =>
    applicationServices().conversations.delete(id, {
      owners: [],
      forgetDerivedData,
    }),
};
