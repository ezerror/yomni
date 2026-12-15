import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConversationRecordCommit } from "@yomni/contracts/conversation-records";
import type { PluginContext, ServiceCallContext } from "@yomni/contracts/plugin";
import { recordMessages, restoreRecordMessages } from "@yomni/plugin-sdk/conversation-records";
import { expect, it, vi } from "vitest";
import { startCodexTerminalServer } from "../src/adapters/codex-terminal-server";
import { prepareCodexTerminalHandoff } from "../src/codex-terminal-handoff";
import type { ConnectionService } from "../src/connection-service";
import { codexTurnMessages, readCodexHistory, repairCodexHistory } from "../src/protocols/codex-history-items";

vi.mock("../src/adapters/codex-terminal-server", { spy: true });

const date = "2026-12-09T00:00:00.000Z";
const turnId = "turn-1";
const event = (type: string, fields = {}) => ({ type: "event_msg", payload: { type, turn_id: turnId, ...fields } });
const item = (type: string, id: string, fields = {}) => event("item_completed", { item: { type, id, ...fields } });
const response = (type: string, fields: object) => ({ type: "response_item", payload: { type, ...fields } });
const user = { id: "codex-user", role: "user", createdAt: date, content: "Check this project" } as const;
const assistant = { id: "codex-assistant", role: "assistant", createdAt: date, content: "Starting now", phase: "commentary" } as const;
const userItem = { type: "userMessage", id: "user", content: [{ type: "text", text: user.content }] };
const assistantItem = { type: "agentMessage", id: "assistant", text: assistant.content, phase: assistant.phase };
const command = { id: "read", command: "Get-Content note.md", cwd: "D:/fixture", exitCode: 2, aggregatedOutput: "not found", status: "failed" };

async function fixture(rows: object[]) {
  const dir = await mkdtemp(join(tmpdir(), "yomni-codex-history-"));
  try {
    const path = join(dir, "rollout.jsonl");
    await writeFile(path, [{ type: "session_meta", payload: { id: "original" } }, event("task_started"), ...rows]
      .map((row) => JSON.stringify({ timestamp: date, ...row })).join("\n"));
    const signal = new AbortController().signal;
    expect((await readCodexHistory(path, "different", signal)).size).toBe(0);
    return await readCodexHistory(path, "original", signal);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

it("restores Codex's ordered command, image, patch and MCP records with paired results", async () => {
  const history = await fixture([
    response("message", { id: "user", role: "user", content: [{ text: user.content }] }),
    response("message", { id: "assistant", role: "assistant", phase: "commentary", content: [{ text: assistant.content }] }),
    response("function_call", { call_id: "old-cmd", name: "exec_command", arguments: '{"cmd":"Get-Content note.md"}' }),
    item("CommandExecution", command.id, { command: ["Get-Content", "note.md"], exit_code: 2, aggregated_output: "not found", status: "failed" }),
    response("function_call_output", { call_id: "old-cmd", output: "not found" }),
    item("ImageView", "image", { path: "capture.png" }),
    item("FileChange", "patch", { status: "completed", changes: { "note.md": { type: "add", content: "hello" } } }),
    item("McpToolCall", "mcp", { server: "workspace", tool: "read_file", status: "completed", result: { content: [{ text: "hello" }] } }),
    event("turn_aborted"),
  ]);
  const messages = history.get(turnId)!;
  expect(messages.map((message) => message.id)).toEqual([
    user.id, assistant.id, "codex-read", "codex-read-result", "codex-image", "codex-image-result",
    "codex-patch", "codex-patch-result", "codex-mcp", "codex-mcp-result", "codex-interrupted-turn-1",
  ]);
  expect(messages[2]?.toolCalls?.[0]).toMatchObject({ id: "codex:read", name: "cli.commandExecution" });
  expect(messages[3]).toMatchObject({ toolCallId: "codex:read", content: "not found", outcome: "failed", commandOutcome: { exitCode: 2 } });
  expect(messages[4]?.toolCalls?.[0]).toMatchObject({ name: "cli.imageView", input: { path: "capture.png" } });
  expect(messages[6]?.toolCalls?.[0]).toMatchObject({ name: "cli.fileChange", input: { changes: [{ path: "note.md", diff: "hello" }] } });
  expect(messages[9]).toMatchObject({ toolCallId: "codex:mcp", content: "hello" });

  const rpc = { id: turnId, status: "interrupted", items: [userItem, assistantItem, { ...command, type: "commandExecution" }] };
  expect(codexTurnMessages(rpc, messages).map(({ id }) => id)).toEqual(messages.map(({ id }) => id));

  const legacy = [{ ...user, id: "chat-0" }, { ...assistant, id: "chat-1" }];
  const repaired = repairCodexHistory("chat", legacy, history)!;
  expect(repaired.slice(0, 2)).toEqual(legacy);
  expect(repaired.at(-1)?.runInterruption?.startMessageId).toBe("chat-0");
  expect(repairCodexHistory("chat", repaired, history)).toBeUndefined();
  expect(repairCodexHistory("chat", [{ ...legacy[0]!, content: "Edited prompt" }, legacy[1]!], history)).toBeUndefined();
});

it("recovers legacy tool calls and upgrades existing terminal card names without changing their identity", async () => {
  const history = await fixture([
    event("user_message", { message: user.content }),
    response("function_call", { call_id: "old-cmd", name: "exec_command", arguments: '{"cmd":"Get-Content note.md"}' }),
    response("function_call_output", { call_id: "old-cmd", output: "Process exited with code 0\nhello" }),
    event("agent_message", { message: assistant.content }),
  ]);
  expect(history.get(turnId)?.[2]).toMatchObject({ content: "Process exited with code 0\nhello", commandOutcome: { exitCode: 0 } });
  const rpc = codexTurnMessages({ id: turnId, status: "completed", items: [userItem, { ...command, type: "commandExecution" }] });
  const previous = rpc[1]!.toolCalls![0]!;
  const old = [rpc[0]!, { ...rpc[1]!, toolCalls: [{ ...previous, id: "read", name: "commandExecution" }] },
    { ...rpc[2]!, toolCallId: "read" }];
  const repaired = repairCodexHistory("chat", old, new Map())!;
  expect(repaired[1]?.toolCalls?.[0]).toMatchObject({ id: "read", name: "cli.commandExecution" });
  expect(repaired[2]).toEqual(old[2]);
});

it("repairs historical activity metadata without replacing existing messages or adding token metrics", async () => {
  const path = "file:///D:/fixture/capture.png";
  const progress = { kind: "progress", runningLabel: "Checking files", completedLabel: "Checked files" };
  const history = await fixture([
    response("message", { id: "user", role: "user", content: [{ text: user.content }] }),
    item("McpToolCall", "summary", { server: "codex_app", tool: "update_running_summary", arguments: { labels: [progress.runningLabel, progress.completedLabel] } }),
    item("ImageView", "image", { path }),
    response("message", { id: "assistant", role: "assistant", phase: "final_answer", content: [{ text: assistant.content }] }),
    event("task_complete", { duration_ms: 8200 }),
  ]);
  const messages = history.get(turnId)!;
  const previous = messages.map(({ turnDurationMs: _duration, ...message }) => ({ ...message,
    ...(message.toolCalls ? { toolCalls: message.toolCalls.map(({ cliActivity: _activity, ...call }) => call) } : {}),
  }));
  const repaired = repairCodexHistory("chat", previous, history)!;
  expect(repaired.map((message) => message.id)).toEqual(previous.map((message) => message.id));
  expect(repaired[1]?.toolCalls?.[0]?.cliActivity).toEqual(progress);
  expect(repaired[3]?.toolCalls?.[0]?.cliActivity).toEqual({ kind: "image-view", paths: [path] });
  expect(repaired.at(-1)?.turnDurationMs).toBe(8200);
  expect(repaired.at(-1)?.metrics).toBeUndefined();
  expect(repairCodexHistory("chat", repaired, history)).toBeUndefined();
});

it.each([
  ["TERMINAL_PENDING", { pending: true, lastMessageId: assistant.id }],
  ["TERMINAL_UNLINKED", undefined],
  ["TERMINAL_HISTORY", { lastMessageId: "missing" }],
  ["TERMINAL_UNSYNCED", { lastMessageId: assistant.id }],
] as const)("identifies %s before launching and leaves chat history intact", async (code, binding) => {
  const signal = new AbortController().signal;
  const release = vi.fn();
  const write = vi.fn();
  const record = { projectId: "project", messages: recordMessages([assistant, user]) };
  const host = { signal, services: {
    recordsQuery: { call: async () => record },
    recordsWrite: { call: write },
    workspaceContext: { call: async () => ({ path: process.cwd() }) },
  } } as unknown as PluginContext;
  const connections = {
    acquireCodexConversation: () => release,
    store: { loadConversationBinding: async () => binding, findLegacyConversationBinding: async () => undefined },
  } as unknown as ConnectionService;
  const before = vi.mocked(startCodexTerminalServer).mock.calls.length;
  await expect(prepareCodexTerminalHandoff(host, connections,
    { model: "fixture", profileId: "profile", reasoningEffort: "none" },
    { projectId: "project", sessionId: "chat", signal } as ServiceCallContext,
    signal, "codex", { executable: "codex", name: "Codex", args: [] }, [], "own",
  )).rejects.toMatchObject({ code });
  expect(startCodexTerminalServer).toHaveBeenCalledTimes(before);
  expect(write).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledOnce();
});

it.each([false, true])("commits the terminal's tools once after handoff or confirmed interruption (active: %s)", async (active) => {
  const dir = await mkdtemp(join(tmpdir(), "yomni-codex-handoff-"));
  const path = join(dir, "rollout.jsonl");
  const signal = new AbortController().signal;
  const previous = { ...user, id: "previous", content: "Previous request" };
  let record = { id: "chat", projectId: "project", messages: recordMessages([previous]), revision: 1 };
  const commit = vi.fn(async (_method: string, input: ConversationRecordCommit) => {
    expect(input.expectedRevision).toBe(record.revision);
    record = { ...record, revision: record.revision + 1, messages: input.messages ?? [...record.messages, ...input.appendMessages ?? []] };
    return record;
  });
  const close = vi.fn(async () => {});
  const relinquish = vi.fn();
  const save = vi.fn(async () => {});
  let running = active;
  const interrupt = vi.fn(() => { running = false; });
  vi.mocked(startCodexTerminalServer).mockResolvedValueOnce({
    endpoint: "ws://127.0.0.1:1", token: "fixture-token", close, subscribe: () => () => {},
    request: async <T,>(method: string, input: unknown) => {
      if (method === "turn/interrupt") {
        expect(input).toEqual({ threadId: "original", turnId });
        interrupt();
        return {} as T;
      }
      return ({
      "thread/loaded/list": { data: ["original"] },
      "thread/read": { thread: { id: "original", path, status: { type: running ? "active" : "idle" } } },
      "thread/turns/list": { data: [
        { id: turnId, status: running ? "inProgress" : "interrupted", items: [userItem, assistantItem, { ...command, type: "commandExecution" }] },
        { id: "previous-turn", status: "completed", items: [] },
      ] },
      }[method]) as T;
    },
  });
  try {
    const rows = [{ type: "session_meta", payload: { id: "original" } }, event("task_started"),
      item("UserMessage", "user", { content: [{ text: user.content }] }),
      item("AgentMessage", "assistant", { text: assistant.content, phase: "commentary" }),
      item("CommandExecution", "read", command), item("ImageView", "image", { path: "capture.png" }), event("turn_aborted")];
    await writeFile(path, rows.map((row) => JSON.stringify({ timestamp: date, ...row })).join("\n"));
    const host = { signal, services: {
      recordsQuery: { call: async () => record }, recordsWrite: { call: commit },
      workspaceContext: { call: async () => ({ path: dir }) },
    } } as unknown as PluginContext;
    const connections = {
      acquireCodexConversation: () => relinquish,
      store: {
        get: async () => ({ models: ["fixture"] }),
        loadConversationBinding: async () => ({
          threadId: "original", lastMessageId: previous.id, lastTurnId: "previous-turn", codexApproval: "never",
        }),
        saveConversationBinding: save,
      },
      codexWindowsSandbox: async () => undefined,
    } as unknown as ConnectionService;
    const launch = await prepareCodexTerminalHandoff(host, connections,
      { model: "fixture", profileId: "profile", reasoningEffort: "none" },
      { projectId: "project", sessionId: "chat", signal } as ServiceCallContext,
      signal, "codex", { executable: "codex", name: "Codex", args: [] }, [], "own");
    if (active) {
      await expect(launch.requestFinish?.()).rejects.toMatchObject({ code: "managed-terminal-busy" });
      expect(interrupt).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
      await expect(launch.requestFinish?.({ interrupt: true })).resolves.toBe(true);
    }
    await Promise.all([launch.requestFinish?.(), launch.requestFinish?.(), launch.release?.()]);
    expect(interrupt).toHaveBeenCalledTimes(active ? 1 : 0);
    expect(commit).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(relinquish).toHaveBeenCalledOnce();
    const saved = restoreRecordMessages(record.messages);
    expect(saved.map(({ id }) => id)).toEqual([previous.id, user.id, assistant.id,
      "codex-read", "codex-read-result", "codex-image", "codex-image-result", "codex-interrupted-turn-1"]);
    expect(saved[4]).toMatchObject({ content: "not found", commandOutcome: { exitCode: 2 } });
    expect(saved.at(-1)?.runInterruption).toMatchObject({ status: "interrupted", startMessageId: user.id });
    expect(save).toHaveBeenCalledWith("profile", "chat", "project", expect.objectContaining({
      threadId: "original", lastTurnId: turnId, lastMessageId: "codex-image-result",
    }));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
