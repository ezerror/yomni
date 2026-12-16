import type { ChatMessage, ToolDefinition } from "@yomni/contracts";
import { expect, it } from "vitest";
import {
  conversationFindDocumentPatch,
  conversationFindDocuments,
  conversationSourceOutputCallId,
  type FindDocument,
} from "../ui/features/chat/conversation-find-documents";
import { ConversationFindIndex } from "../ui/features/chat/conversation-find-index";
import { ConversationFindSession } from "../ui/features/chat/conversation-find-session";

function findAll(index: ConversationFindIndex, documents: readonly FindDocument[], query: string) {
  const results = index.find(documents, query);
  return Array.from({ length: results.count }, (_, position) => results.at(position));
}

it("sends only a changed document range and preserves the selected occurrence in the worker", () => {
  const history = {
    id: "history",
    text: "target ".repeat(10_000),
    markdown: false,
  };
  const earlier = { id: "earlier", text: "previous target", markdown: false };
  const reply = { id: "reply", text: "final target", markdown: false };
  const documents = [history, earlier, reply];
  const session = new ConversationFindSession();
  expect(
    session.apply({ query: "target", documents, preserve: false }).count,
  ).toBe(10_002);
  const selected = session.apply({ direction: -1 });
  expect(selected.match?.messageId).toBe("reply");

  const revised = { ...earlier, text: "edited target target" };
  const next = [{ ...history }, revised, { ...reply }];
  const patch = conversationFindDocumentPatch(documents, next);
  expect(patch).toEqual({ start: 1, deleteCount: 1, insert: [revised] });
  expect(session.apply({ query: "target", patch, preserve: true })).toEqual({
    count: 10_003,
    index: 10_002,
    match: { messageId: "reply", occurrence: 0 },
  });

  const shortened = [{ ...history }, { ...revised }];
  const removal = conversationFindDocumentPatch(next, shortened);
  expect(removal).toEqual({ start: 2, deleteCount: 1, insert: [] });
  expect(
    session.apply({ query: "target", patch: removal, preserve: true }),
  ).toEqual({
    count: 10_002,
    index: 0,
    match: { messageId: "history", occurrence: 0 },
  });
});

it("puts new documents at the end and ignores changes to unindexed file metadata", () => {
  const change = {
    id: "turn",
    toolCallId: "write",
    fileIndex: 0,
    change: { path: "todo.txt", before: "", after: "todo", status: "pending" },
  };
  const applied = {
    ...change,
    change: { ...change.change, status: "applied" },
  };
  const newOutput = { id: "next", text: "new output", markdown: false };
  expect(conversationFindDocumentPatch([change], [applied])).toBeUndefined();
  expect(conversationFindDocumentPatch([change], [applied, newOutput])).toEqual(
    {
      start: 1,
      deleteCount: 0,
      insert: [newOutput],
    },
  );
  const renamed = {
    ...change,
    change: { ...change.change, movePath: "renamed.txt" },
  };
  expect(conversationFindDocumentPatch([change], [renamed])).toEqual({
    start: 0,
    deleteCount: 1,
    insert: [renamed],
  });
});

it("returns only the active occurrence and wraps through a large exact count", () => {
  const session = new ConversationFindSession();
  const documents = [
    { id: "head", text: "target", markdown: false },
    { id: "tail", text: "target ".repeat(30_000), markdown: false },
  ];
  const first = { count: 30_001, index: 0, match: { messageId: "head", occurrence: 0 } };
  expect(session.apply({ query: "target", documents, preserve: false })).toEqual(first);
  expect(session.apply({ direction: -1 })).toEqual({
    count: 30_001,
    index: 30_000,
    match: { messageId: "tail", occurrence: 29_999 },
  });
  expect(session.apply({ direction: 1 })).toEqual(first);
  expect(session.apply({ query: "missing", preserve: false })).toEqual({ count: 0, index: 0 });
});

it("preserves the active address when earlier matches arrive and resets a new search", () => {
  const session = new ConversationFindSession();
  const first = { id: "first", text: "target", markdown: false };
  const second = { id: "second", text: "target target", markdown: false };
  const documents = [first, second];
  session.apply({ query: "target", documents, preserve: false });
  session.apply({ direction: -1 });
  const updated = [{ ...first, text: "target target" }, second];
  expect(session.apply({ query: "target", documents: updated, preserve: true })).toEqual({
    count: 4,
    index: 3,
    match: { messageId: "second", occurrence: 1 },
  });
  expect(session.apply({ query: "target", preserve: false })).toEqual({
    count: 4,
    index: 0,
    match: { messageId: "first", occurrence: 0 },
  });
});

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
  expect(findAll(index, documents, "cedar orbit")).toEqual([
    { messageId: "question", occurrence: 0 },
    { messageId: "reply", occurrence: 0 },
    { messageId: "reply", occurrence: 1 },
  ]);
  expect(findAll(index, documents, "private-destination")).toEqual([]);
  expect(findAll(index, documents.slice(1), "CEDAR ORBIT")).toHaveLength(2);
});

it("updates matching text after a stored message is edited", () => {
  const index = new ConversationFindIndex();
  const document = { id: "reply", text: "Status (x+y).", markdown: true };
  expect(findAll(index, [document], "status (X+Y).")).toHaveLength(1);
  expect(findAll(index, [{ ...document, text: "Status (x-y)." }], "status (X+Y).")).toEqual([]);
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

it("indexes displayed CLI commands and outputs as distinct targets", () => {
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
        { id: "claude", name: "cli.Bash", input: { command: "cat CHECK_SCRIPT_BASH" } },
      ],
    },
    {
      id: "one",
      role: "tool",
      toolCallId: "native",
      content: '{"error":"TEST"}\r\n',
      outcome: "completed",
    },
    { id: "two", role: "tool", toolCallId: "plugin", content: "TEST\r\n" },
    {
      id: "three",
      role: "tool",
      toolCallId: "claude",
      content: JSON.stringify([{ type: "text", text: "CHECK_OUTPUT_BASH\nsecond line" }]),
    },
  ] as ChatMessage[];
  const documents = conversationFindDocuments(messages, false);
  const index = new ConversationFindIndex();

  expect(findAll(index, documents, "TEST")).toEqual([
    { messageId: "turn", occurrence: 0, part: "command", toolCallId: "native" },
    { messageId: "turn", occurrence: 0, part: "output", toolCallId: "native" },
  ]);
  expect(findAll(index, documents, "powershell.exe")).toEqual([]);
  expect(findAll(index, documents, "CHECK_SCRIPT_BASH")).toEqual([
    { messageId: "turn", occurrence: 0, part: "command", toolCallId: "claude" },
  ]);
  expect(findAll(index, documents, "CHECK_OUTPUT_BASH second line")).toEqual([
    { messageId: "turn", occurrence: 0, part: "output", toolCallId: "claude" },
  ]);
  expect(findAll(index, documents, '"type":"text"')).toEqual([]);
  expect(findAll(index, documents, "D:\\project")).toEqual([
    { messageId: "turn", occurrence: 0, part: "directory", toolCallId: "native" },
  ]);
});

it("indexes saved output from terminal plugins using their presentation kind", () => {
  const tools: ToolDefinition[] = [
    {
      id: "plugin_shell",
      title: "Plugin shell",
      description: "Run a command",
      inputSchema: {},
      requiredPermissions: [],
      presentation: { kind: "terminal", icon: "terminal", tone: "slate" },
    },
  ];
  const messages = [
    { id: "turn", role: "user", content: "Check the terminal logs" },
    {
      id: "calls",
      role: "assistant",
      content: "",
      toolCalls: [
        { id: "success", name: "plugin-shell", input: {} },
        { id: "failure", name: "plugin_shell", input: {} },
        { id: "other", name: "file_lookup", input: {} },
      ],
    },
    {
      id: "success-result",
      role: "tool",
      toolCallId: "success",
      content: JSON.stringify({ output: "line one\r\nneedle\r\nneedle", logPath: "internal marker" }),
    },
    {
      id: "failure-result",
      role: "tool",
      toolCallId: "failure",
      outcome: "failed",
      content: JSON.stringify({ stdout: "needle", error: "exit 7" }),
    },
    {
      id: "other-result",
      role: "tool",
      toolCallId: "other",
      content: JSON.stringify({ output: "needle" }),
    },
  ] as ChatMessage[];
  const documents = conversationFindDocuments(messages, false, tools);
  const index = new ConversationFindIndex();
  expect(findAll(index, documents, "needle")).toEqual([
    { messageId: "turn", occurrence: 0, part: "output", toolCallId: "success" },
    { messageId: "turn", occurrence: 1, part: "output", toolCallId: "success" },
    { messageId: "turn", occurrence: 0, part: "output", toolCallId: "failure" },
  ]);
  expect(findAll(index, documents, "line one needle")).toHaveLength(1);
  expect(findAll(index, documents, "internal marker")).toEqual([]);
});

it("routes history hits to the recorded call whose visible output actually contains the match", () => {
  const tools: ToolDefinition[] = [
    {
      id: "terminal_execute",
      title: "Terminal",
      description: "Run a command",
      inputSchema: {},
      requiredPermissions: [],
      presentation: { kind: "terminal", icon: "terminal", tone: "slate" },
    },
  ];
  const messages = [
    {
      id: "calls",
      role: "assistant",
      content: "",
      toolCalls: [
        { id: "native", name: "cli.commandExecution" },
        { id: "plugin", name: "terminal_execute" },
      ],
    },
    { id: "native-result", role: "tool", toolCallId: "native", content: "same result" },
    {
      id: "plugin-result",
      role: "tool",
      toolCallId: "plugin",
      content: JSON.stringify({ stdout: "same result", logPath: "internal marker" }),
    },
    { id: "missing-result", role: "tool", toolCallId: "missing", content: "same result" },
    { id: "reply", role: "assistant", content: "same result" },
  ] as ChatMessage[];

  expect(conversationSourceOutputCallId(messages, "native-result", "SAME RESULT", tools)).toBe("native");
  expect(conversationSourceOutputCallId(messages, "plugin-result", "same result", tools)).toBe("plugin");
  expect(conversationSourceOutputCallId(messages, "plugin-result", "internal marker", tools)).toBeUndefined();
  expect(conversationSourceOutputCallId(messages, "missing-result", "same result", tools)).toBeUndefined();
  expect(conversationSourceOutputCallId(messages, "reply", "same result", tools)).toBeUndefined();
});

it("finds a running native log before it completes and replaces its preview with the saved result", () => {
  const messages = [
    { id: "turn", role: "user", content: "Run the command" },
  ] as ChatMessage[];
  const call = {
    id: "native",
    name: "cli.commandExecution",
    input: { command: "Write-Output" },
    activityOrder: 1,
    outputPreview: "live marker row 01",
  };
  const live = {
    id: "stream",
    role: "assistant",
    sourceRunId: "run",
    content: "",
    createdAt: "",
    toolCalls: [call],
  } as ChatMessage;
  const index = new ConversationFindIndex();
  const expected = { messageId: "turn", occurrence: 0, part: "output", toolCallId: "native" };
  expect(findAll(index, conversationFindDocuments(messages, true, [], {
    message: live,
    results: new Map(),
  }), "live marker")).toEqual([expected]);

  const completed = {
    id: "result",
    role: "tool",
    toolCallId: "native",
    content: "live marker row 01\nlive marker row 02",
  } as ChatMessage;
  const streamedResult = new Map([["native", completed]]);
  expect(findAll(index, conversationFindDocuments(messages, true, [], {
    message: live,
    results: streamedResult,
  }), "live marker")).toEqual([expected, { ...expected, occurrence: 1 }]);

  const saved = [...messages, { ...live, id: "saved-call" }, completed];
  expect(findAll(index, conversationFindDocuments(saved, true, [], {
    message: live,
    results: streamedResult,
  }), "live marker")).toEqual([expected, { ...expected, occurrence: 1 }]);
});

it("finds live contributed terminal output and replaces it with the final result", () => {
  const messages = [{ id: "turn", role: "user", content: "Run the command" }] as ChatMessage[];
  const tools = [{ id: "terminal_execute", presentation: { kind: "terminal" } }] as ToolDefinition[];
  const message = {
    id: "stream",
    role: "assistant",
    sourceRunId: "run",
    content: "",
    toolCalls: [
      { id: "terminal", name: "terminal_execute" },
      { id: "other", name: "filesystem_read" },
    ],
  } as ChatMessage;
  const terminalOutputs = new Map([["terminal", "marker row 01"], ["other", "marker hidden"]]);
  const index = new ConversationFindIndex();
  const match = { messageId: "turn", occurrence: 0, part: "output", toolCallId: "terminal" };
  const live = { message, terminalOutputs, results: new Map<string, ChatMessage>() };
  expect(findAll(index, conversationFindDocuments(messages, true, tools, live), "marker")).toEqual([match]);

  const result = {
    id: "result",
    role: "tool",
    toolCallId: "terminal",
    content: JSON.stringify({ output: "marker row 01\nmarker row 02" }),
  } as ChatMessage;
  live.results.set("terminal", result);
  const completed = [match, { ...match, occurrence: 1 }];
  expect(findAll(index, conversationFindDocuments(messages, true, tools, live), "marker")).toEqual(completed);
  expect(findAll(index, conversationFindDocuments([...messages, message, result], false, tools), "marker")).toEqual(completed);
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
  expect(findAll(index, conversationFindDocuments(messages, false), "inspect workspace")).toEqual([
    { messageId: "progress", occurrence: 0, part: "reasoning" },
    { messageId: "progress", occurrence: 0, part: "progress" },
    { messageId: "answer", occurrence: 0, part: "reasoning" },
    { messageId: "answer", occurrence: 0 },
  ]);
});

it.each([
  { label: "applied", content: "Applied" },
  { label: "declined", content: '{"error":"PERMISSION_DENIED","reason":"user_rejected"}' },
])("indexes the rendered diff of a $label file change", ({ content }) => {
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
            diff: "@@ -8,2 +10,2 @@\n context marker\n-old marker\n+new marker\n" +
              `@@ -40,199 +70,199 @@\n${" context\n".repeat(198)}-deep before\n+deep after\n`,
          },
          {
            path: "todo/deleted.txt",
            kind: { type: "delete" },
            diff: `${"padding\n".repeat(200)}deep delete\n`,
          },
        ] },
      }],
    },
    { id: "result", role: "tool", toolCallId: "native", content },
  ] as ChatMessage[];
  const documents = conversationFindDocuments(messages, false);
  const index = new ConversationFindIndex();
  const location = { messageId: "turn", occurrence: 0, toolCallId: "native" };

  expect(findAll(index, documents, "marker")).toEqual([
    { ...location, part: "file-line", fileIndex: 1, diffPage: 0, diffCell: "right:10" },
    { ...location, part: "file-line", fileIndex: 1, diffPage: 0, diffCell: "left:9" },
    { ...location, part: "file-line", fileIndex: 1, diffPage: 0, diffCell: "right:11" },
  ]);
  expect(findAll(index, documents, "renamed.txt")).toEqual([
    { ...location, part: "file-path", fileIndex: 1 },
  ]);
  expect(findAll(index, documents, "only-visible-line")).toEqual([
    { ...location, part: "file-line", fileIndex: 0, diffPage: 0, diffCell: "right:1" },
  ]);
  expect(findAll(index, documents, "@@")).toEqual([]);
  expect(findAll(index, documents, "beyond-preview")).toEqual([
    { ...location, part: "file-line", fileIndex: 0, diffPage: 1, diffCell: "right:201" },
  ]);
  expect(findAll(index, documents, "deep")).toEqual([
    { ...location, part: "file-line", fileIndex: 1, diffPage: 1, diffCell: "left:238" },
    { ...location, part: "file-line", fileIndex: 1, diffPage: 1, diffCell: "right:268" },
    { ...location, part: "file-line", fileIndex: 2, diffPage: 1, diffCell: "left:201" },
  ]);
});

it.each(["edit", "write"])("indexes a completed native %s preview and hides a failed one", name => {
  const content = "fresh line";
  const change = name === "write" ? { path: "src/pi.ts", after: content } :
    { path: "src/pi.ts", patch: "@@ -1 +1 @@\n-old\n+" + content + "\n" };
  const messages = [
    { id: "turn", role: "user", content: "change" },
    { id: "assistant", role: "assistant", content: "", toolCalls: [{ id: "a", name, input: { path: change.path } }] },
    { id: "result", role: "tool", toolCallId: "a", outcome: "completed", content: "done", toolFileChange: change },
  ] as ChatMessage[];
  const find = (rows: ChatMessage[]) => findAll(new ConversationFindIndex(), conversationFindDocuments(rows, false), content);
  expect(find(messages)).toMatchObject([{ toolCallId: "a", part: "file-line", fileIndex: 0, diffPage: 0 }]);
  expect(find([...messages.slice(0, 2), { ...messages[2]!, outcome: "failed" }])).toEqual([]);
});
