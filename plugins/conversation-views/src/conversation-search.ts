import type {
  ConversationSearchMessageMatch,
  ConversationSearchResult,
  ConversationUserMessageSearchPage,
  SessionId,
} from "@yomni/contracts";
import { displayMessageContent } from "@yomni/plugin-sdk/conversation-content";
import type { ConversationWorkflowClient as ConversationService } from "@yomni/plugin-sdk/conversation-workflow";
import type { HistorySearchPage as HistoryIndexPage } from "@yomni/contracts/history-search";
import { CONVERSATION_SEARCH_RESULT_LIMIT as LIMIT } from "../shared/search-limits";

const EXCERPT_LIMIT = 240;

type ConversationSource = NonNullable<
  Awaited<ReturnType<ConversationService["get"]>>
>;
type Message = ConversationSource["messages"][number];

export function searchConversationUserMessages(
  conversation: Pick<ConversationSource, "messages">,
  query: string,
  offset: number,
): ConversationUserMessageSearchPage {
  const { messages } = conversation;
  const start = sideConversationMessageStart(conversation);
  const term = query.trim().toLocaleLowerCase();
  const hits: ConversationUserMessageSearchPage["hits"][number][] = [];
  for (let index = messages.length - 1 - offset; index >= start; index--) {
    const message = messages[index]!;
    if (
      message.role !== "user" ||
      message.delegationReport ||
      message.setupActivity
    )
      continue;
    const content = displayMessageContent(message).trim();
    if (!content) continue;
    const position = content.toLocaleLowerCase().indexOf(term);
    if (position < 0) continue;
    if (hits.length === LIMIT)
      return { hits, nextOffset: messages.length - 1 - index };
    hits.push({
      messageId: message.id,
      excerpt: excerpt(content, position, term.length),
      createdAt: message.createdAt,
    });
  }
  return { hits };
}

/** A side chat can carry a parent-history prefix that its message view hides. */
function sideConversationMessageStart(conversation: object): number {
  const side =
    "sideConversation" in conversation
      ? conversation.sideConversation
      : undefined;
  const inherited =
    side && typeof side === "object" && "inheritedMessageCount" in side
      ? side.inheritedMessageCount
      : undefined;
  return typeof inherited === "number" &&
    Number.isSafeInteger(inherited) &&
    inherited > 0
    ? inherited
    : 0;
}

/** Search current conversation titles and message text; indexed hits are checked against the source. */
export async function searchConversations(
  conversations: Pick<ConversationService, "list" | "get">,
  index: {
    search(
      projectId: string | undefined,
      query: string,
      offset: number,
    ): Promise<HistoryIndexPage | null>;
  },
  projectIds: readonly (string | undefined)[],
  query: string,
  {
    signal,
    messagesPerConversation = 1,
  }: {
    signal?: AbortSignal;
    messagesPerConversation?: number;
  } = {},
): Promise<readonly ConversationSearchResult[]> {
  const term = query.trim().toLocaleLowerCase();
  const summaries = (
    await Promise.all(projectIds.map((id) => conversations.list(id)))
  )
    .flat()
    .filter((item) => !item.deletedAt && !item.delegationSource);
  summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const summaryResult = ({
    id,
    projectId,
    title,
    updatedAt,
  }: (typeof summaries)[number]) => ({
    id,
    ...(projectId ? { projectId } : {}),
    title,
    updatedAt,
  });
  if (!term) return summaries.slice(0, LIMIT).map(summaryResult);

  const matches = new Map<SessionId, ConversationSearchMessageMatch[]>();
  for (const item of summaries) {
    if (matches.size < LIMIT && item.title.toLocaleLowerCase().includes(term))
      matches.set(item.id, []);
  }
  const canAdd = (id: SessionId) => {
    const previous = matches.get(id);
    return previous
      ? previous.length < messagesPerConversation
      : matches.size < LIMIT;
  };
  const append = (id: SessionId, candidates: Iterable<Message | undefined>) => {
    const found = matches.get(id) ?? [];
    for (const message of candidates) {
      if (found.length >= messagesPerConversation) break;
      if (
        !message ||
        message.role === "system" ||
        found.some((hit) => hit.messageId === message.id)
      )
        continue;
      const position = message.content.toLocaleLowerCase().indexOf(term);
      if (position < 0) continue;
      found.push({
        messageId: message.id,
        role: message.role,
        excerpt: excerpt(message.content, position, term.length),
      });
    }
    if (found.length) matches.set(id, found);
  };
  const readSource = async (id: SessionId, projectId: string | undefined) => {
    signal?.throwIfAborted();
    const source = await conversations.get(id);
    return source && !source.deletedAt && source.projectId === projectId
      ? source
      : null;
  };
  const available = new Map(summaries.map((item) => [item.id, item]));
  for (const projectId of projectIds) {
    let offset = 0;
    for (let pageNumber = 0; pageNumber < 5; pageNumber++) {
      signal?.throwIfAborted();
      const page = await index
        .search(projectId, term, offset)
        .catch(() => null);
      signal?.throwIfAborted();
      if (!page) {
        // The derived index can be unavailable; the record provider remains authoritative.
        for (const item of summaries.filter(
          (summary) => summary.projectId === projectId,
        )) {
          if (!canAdd(item.id)) continue;
          const source = await readSource(item.id, projectId);
          if (source)
            append(
              item.id,
              messagesPerConversation > 1
                ? source.messages.slice().reverse()
                : source.messages,
            );
        }
        break;
      }
      const hitsByConversation = new Map<SessionId, string[]>();
      for (const hit of page.hits) {
        const id = hit.sessionId as SessionId;
        let messageIds = hitsByConversation.get(id);
        if (!messageIds) hitsByConversation.set(id, (messageIds = []));
        messageIds.push(hit.messageId);
      }
      for (const [id, messageIds] of hitsByConversation) {
        const item = available.get(id);
        if (!item || item.projectId !== projectId || !canAdd(id)) continue;
        const source = await readSource(id, projectId);
        if (source)
          append(
            id,
            messageIds.map((messageId) =>
              source.messages.find((message) => message.id === messageId),
            ),
          );
      }
      if (
        page.nextOffset === null ||
        (messagesPerConversation === 1 && matches.size >= LIMIT)
      )
        break;
      offset = page.nextOffset;
    }
  }
  return [...matches]
    .map(([id, hits]) => {
      const primary = hits[0];
      return {
        ...summaryResult(available.get(id)!),
        ...(primary
          ? {
              matchedContent: primary.excerpt,
              matchedMessageId: primary.messageId,
              ...(messagesPerConversation > 1 ? { messageMatches: hits } : {}),
            }
          : {}),
      };
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function excerpt(content: string, position: number, length: number): string {
  const start = Math.max(0, position - 55);
  const end = Math.min(
    content.length,
    position + length + 95,
    start + EXCERPT_LIMIT - 2,
  );
  return `${start ? "…" : ""}${content.slice(start, end).replace(/\s+/g, " ")}${end < content.length ? "…" : ""}`;
}
