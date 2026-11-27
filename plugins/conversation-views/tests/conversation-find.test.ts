import type { ChatMessage } from "@yomni/contracts";
import { expect, it } from "vitest";
import { conversationFindDocuments } from "../ui/features/chat/conversation-find-documents";
import { ConversationFindIndex } from "../ui/features/chat/conversation-find-index";

it("finds repeated occurrences in rendered Markdown and ignores link destinations", () => {
  const index = new ConversationFindIndex();
  const documents = [
    { id: "question", text: "Try Cedar Orbit", markdown: false },
    {
      id: "reply",
      text: "**Cedar** Orbit\n\nCedar Orbit\n\n[Read](https://example.test/private-destination)",
      markdown: true,
    },
  ];
  expect(index.find(documents, "cedar orbit")).toEqual([
    { messageId: "question", occurrence: 0 },
    { messageId: "reply", occurrence: 0 },
    { messageId: "reply", occurrence: 1 },
  ]);
  expect(index.find(documents, "private-destination")).toEqual([]);
  expect(index.find(documents.slice(1), "CEDAR ORBIT")).toHaveLength(2);
});

it("updates matching text after a stored message is edited", () => {
  const index = new ConversationFindIndex();
  const document = { id: "reply", text: "Status (x+y).", markdown: true };
  expect(index.find([document], "status (X+Y).")).toHaveLength(1);
  expect(index.find([{ ...document, text: "Status (x-y)." }], "status (X+Y).")).toEqual([]);
});

it("uses displayed user intent and completed replies in transcript order", () => {
  const message = (id: string, role: ChatMessage["role"], content: string): ChatMessage =>
    ({ id, role, content }) as ChatMessage;
  const messages: ChatMessage[] = [
    { ...message("first", "user", "compiled payload"), contextMode: "compiled", contextInput: "Visible question" },
    { ...message("progress", "assistant", "Progress"), phase: "commentary" },
    message("tool", "tool", "Tool output"),
    message("answer", "assistant", "Finished"),
    message("second", "user", "New question"),
  ];
  expect(conversationFindDocuments(messages, true)).toEqual([
    { id: "first", text: "Visible question", markdown: false },
    { id: "answer", text: "Finished", markdown: true },
    { id: "second", text: "New question", markdown: false },
  ]);
});
