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
    { id: "progress", text: "Progress", markdown: true, part: "progress" },
    { id: "answer", text: "Finished", markdown: true },
    { id: "second", text: "New question", markdown: false },
  ]);
});

it("indexes the displayed Codex command and its output as distinct targets", () => {
  const messages = [
    { id: "turn", role: "user", content: "Check the console" },
    {
      id: "calls",
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "native",
          name: "cli.commandExecution",
          input: {
            command: '"C:\\Windows\\powershell.exe" -Command "Write-Output TEST"',
            cwd: "D:\\project",
          },
        },
        { id: "plugin", name: "terminal_execute", input: { command: "Write-Output TEST" } },
      ],
    },
    { id: "one", role: "tool", toolCallId: "native", content: "TEST\r\n" },
    { id: "two", role: "tool", toolCallId: "plugin", content: "TEST\r\n" },
  ] as ChatMessage[];
  const documents = conversationFindDocuments(messages, false);
  const index = new ConversationFindIndex();

  expect(index.find(documents, "TEST")).toEqual([
    { messageId: "turn", occurrence: 0, part: "command", toolCallId: "native" },
    { messageId: "turn", occurrence: 0, part: "output", toolCallId: "native" },
  ]);
  expect(index.find(documents, "powershell.exe")).toEqual([]);
  expect(index.find(documents, "D:\\project")).toEqual([
    { messageId: "turn", occurrence: 0, part: "directory", toolCallId: "native" },
  ]);
});
