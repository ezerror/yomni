import type { SessionId } from "@yomni/contracts";
import type {
  ConversationWorkflowSummary,
  ConversationWorkflowSnapshot,
} from "@yomni/contracts/conversation-workflow";
export type ConversationSearchResult = Pick<
  ConversationWorkflowSummary,
  "id" | "projectId" | "title" | "updatedAt"
> & {
  readonly matchedContent?: string;
  readonly matchedMessageId?: string;
  readonly matchedText?: string;
};
import type { HistorySearchPage as HistoryIndexPage } from "@yomni/contracts/history-search";

const LIMIT = 12;

/** Search current conversation titles and message text; indexed hits are checked against the source. */
export async function searchConversations(
  conversations: {
    list(
      projectId: string | undefined,
    ): Promise<readonly ConversationWorkflowSummary[]>;
    get(id: SessionId): Promise<ConversationWorkflowSnapshot | null>;
  },
  index: {
    search(
      projectId: string | undefined,
      query: string,
      offset: number,
    ): Promise<HistoryIndexPage | null>;
  },
  projectIds: readonly (string | undefined)[],
  query: string,
): Promise<readonly ConversationSearchResult[]> {
  const matchedText = query.trim();
  const term = matchedText.toLocaleLowerCase();
  const summaries = (
    await Promise.all(projectIds.map((id) => conversations.list(id)))
  )
    .flat()
    .filter((item) => !item.deletedAt && !item.delegationSource);
  summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  if (!term)
    return summaries
      .slice(0, LIMIT)
      .map(({ id, projectId, title, updatedAt }) => ({
        id,
        ...(projectId ? { projectId } : {}),
        title,
        updatedAt,
      }));

  const matches = new Map<string, ConversationSearchResult>();
  for (const item of summaries) {
    if (matches.size < LIMIT && item.title.toLocaleLowerCase().includes(term))
      matches.set(item.id, {
        id: item.id,
        ...(item.projectId ? { projectId: item.projectId } : {}),
        title: item.title,
        updatedAt: item.updatedAt,
      });
  }
  const available = new Map(summaries.map((item) => [item.id, item]));
  for (const projectId of projectIds) {
    let offset = 0;
    for (let pageNumber = 0; pageNumber < 5; pageNumber++) {
      const page = await index
        .search(projectId, term, offset)
        .catch(() => null);
      if (!page) {
        // The derived index can be unavailable; the record provider remains authoritative.
        for (const item of summaries.filter(
          (summary) => summary.projectId === projectId,
        )) {
          if (matches.size >= LIMIT && !matches.has(item.id)) continue;
          const source = await conversations.get(item.id);
          const message = source?.messages.find(
            (entry) =>
              ["user", "assistant", "tool"].includes(entry.role) &&
              entry.content.toLocaleLowerCase().includes(term),
          );
          if (
            !message ||
            !source ||
            source.deletedAt ||
            source.projectId !== projectId
          )
            continue;
          const position = message.content.toLocaleLowerCase().indexOf(term);
          matches.set(item.id, {
            id: item.id,
            ...(projectId ? { projectId } : {}),
            title: item.title,
            updatedAt: item.updatedAt,
            matchedContent: excerpt(message.content, position, term.length),
            matchedMessageId: message.id,
            matchedText,
          });
        }
        break;
      }
      for (const hit of page.hits) {
        const item = available.get(hit.sessionId as SessionId);
        if (
          !item ||
          item.projectId !== projectId ||
          (matches.size >= LIMIT && !matches.has(item.id))
        )
          continue;
        if (matches.get(item.id)?.matchedContent) continue;
        const source = await conversations.get(hit.sessionId as SessionId);
        if (!source || source.deletedAt || source.projectId !== projectId)
          continue;
        const message = source.messages.find(
          (entry) => entry.id === hit.messageId,
        );
        const position =
          message?.content.toLocaleLowerCase().indexOf(term) ?? -1;
        if (position < 0 || !message) continue;
        matches.set(item.id, {
          id: item.id,
          ...(projectId ? { projectId } : {}),
          title: item.title,
          updatedAt: item.updatedAt,
          matchedContent: excerpt(message.content, position, term.length),
          matchedMessageId: message.id,
          matchedText,
        });
      }
      if (page.nextOffset === null || matches.size >= LIMIT) break;
      offset = page.nextOffset;
    }
  }
  return [...matches.values()]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, LIMIT);
}

function excerpt(content: string, position: number, length: number): string {
  const start = Math.max(0, position - 55);
  const end = Math.min(content.length, position + length + 95);
  return `${start ? "…" : ""}${content.slice(start, end).replace(/\s+/g, " ")}${end < content.length ? "…" : ""}`;
}
