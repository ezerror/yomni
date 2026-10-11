import { describe, expect, it, vi } from "vitest";
import type {
  Conversation,
  ConversationSummary,
  SessionId,
} from "@modera/contracts";
import { searchConversations } from "../apps/desktop/src/main/services/conversation-search";

const summary = (
  id: string,
  projectId: string,
  title: string,
  updatedAt: string,
): ConversationSummary => ({
  id: id as SessionId,
  projectId,
  title,
  updatedAt,
});
const source = (item: ConversationSummary, content: string): Conversation => ({
  ...item,
  createdAt: item.updatedAt,
  messages: [
    { id: "message", role: "user", content, createdAt: item.updatedAt },
  ],
});

describe("conversation search", () => {
  it("shows recent conversations across projects and verifies indexed message hits", async () => {
    const first = summary("first", "one", "Planning", "2026-10-09T10:00:00Z");
    const second = summary("second", "two", "Notes", "2026-10-08T10:00:00Z");
    const get = vi.fn(async (id: SessionId) =>
      id === first.id
        ? source(first, "The launch checklist is ready")
        : source(second, "Nothing relevant"),
    );
    const conversations = {
      list: async (projectId: string) =>
        projectId === "one" ? [first] : [second],
      get,
    };
    const index = {
      search: async (projectId: string) => ({
        indexed: true,
        generation: "1",
        hits: [
          {
            sessionId: projectId === "one" ? first.id : second.id,
            messageId: "message",
          },
        ],
        nextOffset: null,
      }),
    };
    expect(
      (await searchConversations(conversations, index, ["one", "two"], "")).map(
        (item) => item.id,
      ),
    ).toEqual(["first", "second"]);
    const found = await searchConversations(
      conversations,
      index,
      ["one", "two"],
      "checklist",
    );
    expect(found).toHaveLength(1);
    expect(found[0]?.matchedContent).toContain("checklist");
    expect(get).toHaveBeenCalled();
  });
  it("finds title and message text when the derived index is unavailable", async () => {
    const item = summary(
      "first",
      "one",
      "Design review",
      "2026-10-09T10:00:00Z",
    );
    const conversations = {
      list: async () => [item],
      get: async () => source(item, "A useful search phrase"),
    };
    const index = { search: async () => null };
    expect(
      (await searchConversations(conversations, index, ["one"], "design"))[0]
        ?.title,
    ).toBe("Design review");
    expect(
      (await searchConversations(conversations, index, ["one"], "useful"))[0]
        ?.matchedContent,
    ).toContain("useful");
  });
});
