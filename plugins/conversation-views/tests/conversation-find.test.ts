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

it("finds rendered reasoning before progress and final text, even for the same message ID", () => {
  const messages = [
    { id: "turn", role: "user", content: "Check the workspace" },
    {
      id: "progress",
      role: "assistant",
      thinking: "**Inspect** workspace",
      content: "Inspect workspace",
      phase: "commentary",
    },
    {
      id: "answer",
      role: "assistant",
      thinking: "Inspect\nworkspace",
      content: "Inspect workspace complete",
    },
  ] as ChatMessage[];
  const index = new ConversationFindIndex();
  expect(index.find(conversationFindDocuments(messages, false), "inspect workspace")).toEqual([
    { messageId: "progress", occurrence: 0, part: "reasoning" },
    { messageId: "progress", occurrence: 0, part: "progress" },
    { messageId: "answer", occurrence: 0, part: "reasoning" },
    { messageId: "answer", occurrence: 0 },
  ]);
});

it("indexes added, removed and context lines at their rendered file cells", () => {
  const messages = [
    { id: "turn", role: "user", content: "Make the change" },
    {
      id: "calls",
      role: "assistant",
      content: "",
      toolCalls: [{
        id: "native",
        name: "cli.fileChange",
        input: { changes: [
          {
            path: "todo/new.txt",
            kind: { type: "add" },
            diff: `only-visible-line\n${"padding\n".repeat(199)}beyond-preview\n`,
          },
          {
            path: "todo/existing.txt",
            kind: { type: "update", move_path: "todo/renamed.txt" },
            diff: "@@ -8,2 +10,2 @@\n context marker\n-old marker\n+new marker\n",
          },
        ] },
      }],
    },
    { id: "result", role: "tool", toolCallId: "native", content: "Applied" },
  ] as ChatMessage[];
  const documents = conversationFindDocuments(messages, false);
  const index = new ConversationFindIndex();
  const location = { messageId: "turn", occurrence: 0, toolCallId: "native" };

  expect(index.find(documents, "marker")).toEqual([
    { ...location, part: "file-line", fileIndex: 1, diffCell: "right:10" },
    { ...location, part: "file-line", fileIndex: 1, diffCell: "left:9" },
    { ...location, part: "file-line", fileIndex: 1, diffCell: "right:11" },
  ]);
  expect(index.find(documents, "renamed.txt")).toEqual([
    { ...location, part: "file-path", fileIndex: 1 },
  ]);
  expect(index.find(documents, "only-visible-line")).toEqual([
    { ...location, part: "file-line", fileIndex: 0, diffCell: "right:1" },
  ]);
  expect(index.find(documents, "@@")).toEqual([]);
  expect(index.find(documents, "beyond-preview")).toEqual([]);
});
