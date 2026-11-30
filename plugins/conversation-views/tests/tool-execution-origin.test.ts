import { expect, it } from "vitest";
import type { ChatMessage, ToolCall } from "@yomni/contracts";
import { toolExecutionOrigin } from "../ui/features/chat/tool-execution-origin";

const call = (name: string, extra?: Partial<ToolCall>): ToolCall => ({
  id: "call",
  name,
  input: {},
  ...extra,
});

it("distinguishes a Codex command and a Yomni tool as soon as each starts", () => {
  expect(
    toolExecutionOrigin(
      call("cli.commandExecution", { executionOrigin: "codex-native" }),
      false,
    ),
  ).toBe("codex");
  expect(
    toolExecutionOrigin(call("cli.Bash", { executionOrigin: "claude-native" }), false),
  ).toBe("claude");
  expect(toolExecutionOrigin(call("filesystem_create"), true)).toBe("yomni");
});

it("identifies historical tools even if their renderer or plugin is unavailable", () => {
  const result: ChatMessage = {
    id: "result",
    role: "tool",
    content: "",
    createdAt: "",
    toolProvenance: {
      tool: "filesystem_read",
      owner: "yomni.filesystem",
      version: "0.4.2",
    },
  };
  expect(toolExecutionOrigin(call("filesystem_read"), false, result)).toBe(
    "yomni",
  );
  expect(
    toolExecutionOrigin(
      call("cli.commandExecution", { activityOrder: 1 }),
      false,
    ),
  ).toBe("codex");
});

it.each(["yomni_tool_search", "yomni_tool_call"])(
  "identifies the reserved Yomni tool %s in older chat history",
  (name) => {
    expect(toolExecutionOrigin(call(name), false)).toBe("yomni");
    expect(toolExecutionOrigin(call(`cli.other/${name}`), false)).toBeUndefined();
  },
);

it("does not attribute external MCP and client tools to Codex or Yomni", () => {
  expect(
    toolExecutionOrigin(
      call("cli.server/read", { executionOrigin: "external-mcp" }),
      true,
    ),
  ).toBeUndefined();
  expect(
    toolExecutionOrigin(
      call("cli.commandExecution", {
        executionOrigin: "external-client",
        activityOrder: 1,
      }),
      false,
    ),
  ).toBeUndefined();
  expect(toolExecutionOrigin(call("cli.Bash"), false)).toBeUndefined();
});
