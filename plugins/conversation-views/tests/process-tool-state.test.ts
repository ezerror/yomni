import { expect, it } from "vitest";
import type { ChatMessage, ToolCall } from "@yomni/contracts";
import { failedToolIds, processToolState } from "../ui/features/chat/process-tool-state";
import { toolResult } from "../ui/features/chat/toolPresentation";

const call = (id: string, name = "cli.commandExecution"): ToolCall => ({
  id,
  name,
  input: {},
});

const result = (
  toolCallId: string,
  content: string,
  outcome?: ChatMessage["outcome"],
): ChatMessage => ({
  id: toolCallId + "-result",
  role: "tool",
  toolCallId,
  createdAt: "",
  content,
  ...(outcome ? { outcome } : {}),
});

it("counts distinct failed calls and matches the states of their rows", () => {
  const nativeFailure = call("native-failure");
  const stdout = call("stdout");
  const stopped = call("stopped");
  const waiting = call("waiting");
  const legacyError = call("legacy-error", "filesystem_create");
  const terminalStopped = call("terminal-stopped", "terminal_execute");
  const terminalError = call("terminal-error", "terminal_execute");
  const calls = [nativeFailure, nativeFailure, stdout, stopped, waiting, legacyError, terminalStopped, terminalError];
  const results = new Map([
    [nativeFailure.id, result(nativeFailure.id, "error text", "failed")],
    [stdout.id, result(stdout.id, '{"error":"ordinary stdout"}', "completed")],
    [stopped.id, result(stopped.id, '{"error":"cancelled"}', "cancelled")],
    [legacyError.id, result(legacyError.id, '{"error":"access denied"}')],
    [terminalStopped.id, result(terminalStopped.id, '{"status":"cancelled"}', "completed")],
    [terminalError.id, result(terminalError.id, '{"status":"completed","exitCode":7}', "completed")],
  ]);

  expect(failedToolIds(calls, results)).toEqual([
    nativeFailure.id, legacyError.id, terminalError.id,
  ]);
  expect(calls.map((tool) => processToolState(tool, results.get(tool.id), true))).toEqual([
    "failed", "failed", "done", "interrupted", "running", "failed", "interrupted", "failed",
  ]);
  expect(failedToolIds([stdout, stopped, waiting], results)).toEqual([]);
  expect(processToolState(waiting, undefined)).toBe("interrupted");
});

it("distinguishes a declined approval from a provider permission error without changing failure counts", () => {
  const tool = call("terminal", "terminal_execute");
  const declined = result(tool.id, JSON.stringify({
    error: "PERMISSION_DENIED",
    reason: "user_rejected",
  }), "failed");
  const providerDenied = result(tool.id, JSON.stringify({ error: "PERMISSION_DENIED" }), "failed");

  expect(toolResult(declined)).toMatchObject({ failed: true, approvalDeclined: true });
  expect(toolResult(providerDenied).approvalDeclined).toBeUndefined();
  expect(failedToolIds([tool], new Map([[tool.id, declined]]))).toEqual([tool.id]);
});

it("preserves MCP server details and distinguishes unknown execution outcomes", () => {
  const tool = call("mcp", "mcp_test_structured");
  const serverError = result(tool.id, JSON.stringify({
    content: [{ type: "text", text: "server detail" }],
    isError: true,
    mcpOutcome: "server-error",
  }), "completed");
  const invalid = result(tool.id, JSON.stringify({
    content: [{ type: "text", text: "text from invalid response" }],
    isError: true,
    mcpOutcome: "invalid-output",
  }), "completed");
  const unavailable = result(tool.id, JSON.stringify({
    error: "MCP_RESULT_UNAVAILABLE: No verifiable response was received.",
  }), "failed");
  expect(processToolState(tool, serverError)).toBe("failed");
  expect(toolResult(serverError)).toMatchObject({ preview: "server detail", mcpOutcome: "server-error" });
  expect(processToolState(tool, invalid)).toBe("failed");
  expect(toolResult(invalid)).toMatchObject({ preview: "text from invalid response", mcpOutcome: "invalid-output" });
  expect(toolResult(unavailable)).toMatchObject({ failed: true, mcpOutcome: "unavailable" });
});
