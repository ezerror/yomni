import type { ChatMessage, ToolCall, ToolDefinition } from "@yomni/contracts";
import { expect, it } from "vitest";
import { toolFilePaths } from "../ui/features/chat/toolPresentation";

it("uses native changes, completed file paths and pending edits in the same turn", () => {
  const definition: ToolDefinition = {
    id: "edit_file",
    title: "Edit file",
    description: "",
    inputSchema: {},
    requiredPermissions: [],
    presentation: { kind: "edit", targets: ["path"] },
  };
  const calls: ToolCall[] = [
    { id: "native", name: "cli.fileChange", input: { changes: [
      { path: "D:/repo/alpha/docs/guide.txt", diff: "text", kind: { type: "add" } },
    ] } },
    { id: "completed", name: "edit_file", input: { path: "beta/docs/guide.txt" } },
    { id: "pending", name: "edit_file", input: { path: "gamma/notes/guide.txt" } },
    { id: "command", name: "run_command", input: { path: "skip/guide.txt" } },
  ];
  const result: ChatMessage = {
    id: "result",
    role: "tool",
    toolCallId: "completed",
    content: JSON.stringify({ path: "D:\\repo\\beta\\docs\\guide.txt" }),
    createdAt: "2026-11-28T00:00:00Z",
  };

  expect(toolFilePaths(calls, new Map([["completed", result]]), [definition])).toEqual([
    "D:/repo/alpha/docs/guide.txt",
    "D:\\repo\\beta\\docs\\guide.txt",
    "gamma/notes/guide.txt",
  ]);
});
