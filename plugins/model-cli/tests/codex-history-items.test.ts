import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { CodexThreadOwners } from "../src/codex-thread-ownership";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConversationRecordCommit } from "@yomni/contracts/conversation-records";
import type { PluginContext, ServiceCallContext } from "@yomni/contracts/plugin";
import { recordMessages, restoreRecordMessages } from "@yomni/plugin-sdk/conversation-records";
import { expect, it, vi } from "vitest";
import { startCodexTerminalServer } from "../src/adapters/codex-terminal-server";
import { nativeWorkspaceKey } from "../src/native-workspace";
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

it("keeps initial wait targets on disk and pairs the native result with only the matching legacy call",async()=>{
  const history=await fixture([
    item("collab_agent_tool_call","spawn",{status:"completed",tool:"spawn_agent",
      receiver_thread_ids:["private"],prompt:"Review"}),
    event("item_started",{item:{id:"wait",type:"collab_agent_tool_call",tool:"wait",receiver_thread_ids:["private"]}}),
    response("function_call",{call_id:"wait",name:"wait_agent",arguments:"{}"}),
    response("function_call_output",{call_id:"wait",output:"duplicate"}),
    item("collab_agent_tool_call","wait",{tool:"wait",status:"completed",receiver_thread_ids:[],
      agents_states:{private:{status:"completed",message:"done"}}}),
    response("function_call",{call_id:"different",name:"wait_agent",arguments:"{}"}),
    response("function_call_output",{call_id:"different",output:"another"}),
  ]);
  const messages=history.get(turnId)!;
  expect(messages.filter(m=>m.role==="tool").map(m=>m.content)).toEqual(["Spawned","done","another"]);
  expect(messages[2]?.toolCalls?.[0]?.input).toEqual({description:"Review"});
});

const multiPatch = {
  "/w/from.txt": { type: "update", move_path: "/w/to.txt", unified_diff: "@@ -2 +2 @@\n-x\n+y\n" },
  "/w/b.txt": { type: "add", content: "one\r\ntwo\r\n" },
};
const restoredPatch = [
  { path: "/w/b.txt", kind: { type: "add" }, diff: "one\r\ntwo\r\n" },
  { path: "/w/from.txt", kind: { type: "update", movePath: "/w/to.txt" }, diff: "@@ -2 +2 @@\n-x\n+y\n" },
];

it.each([undefined, [], {}])("retains all started file changes when the completed rollout omits them %#", async changes => {
  const history = await fixture([
    event("item_started", { item: { id: "patch", type: "file_change", changes: multiPatch } }),
    item("file_change", "patch", { changes, status: "failed" }),
  ]);
  const messages = history.get(turnId)!;
  expect(messages).toHaveLength(2);
  expect(messages[0]?.toolCalls?.[0]?.input).toEqual({ changes: restoredPatch });
  expect(messages[1]).toMatchObject({ toolCallId: "codex:patch", outcome: "failed" });
});

it("keeps renamed paths, content aliases and empty files despite a malformed sibling", async () => {
  const history = await fixture([item("FileChange", "patch", { changes: {
    ...multiPatch, broken: null, empty: { type: "add", content: "" },
    rename: { type: "update", movePath: "new", unifiedDiff: "diff" },
    removed: { type: "delete", diff: "gone" },
  } })]);
  expect(history.get(turnId)?.[0]?.toolCalls?.[0]?.input).toEqual({ changes: [
    ...restoredPatch, { path: "empty", kind: { type: "add" }, diff: "" },
    { path: "removed", kind: { type: "delete" }, diff: "gone" },
    { path: "rename", kind: { type: "update", movePath: "new" }, diff: "diff" },
  ] });
});

it.each([undefined, [], {}])("fills a sparse RPC patch only from the corresponding saved tool %#", async changes => {
  const history = await fixture([item("file_change", "patch", { changes: multiPatch })]);
  const saved = history.get(turnId)!;
  const patch = { type: "fileChange", id: "patch", changes, status: "completed" };
  const messages = codexTurnMessages({ id: turnId, status: "completed", items: [patch] }, saved);
  expect(messages[0]?.toolCalls?.[0]?.input).toEqual({ changes: restoredPatch });
  expect(messages).toHaveLength(2);
  expect(codexTurnMessages({ id: turnId, status: "completed", items: [patch] }, messages)).toEqual(
    messages.map(message => ({ ...message, createdAt: expect.any(String) })),
  );
});

it("does not substitute an older patch for a changed file, unrelated command or different turn", async () => {
  const history = await fixture([event("user_message", { message: "old" }), item("file_change", "patch", { changes: multiPatch })]);
  const saved = history.get(turnId)!;
  const patch = { type: "fileChange", id: "patch", status: "completed" };
  const current = [{ path: "current", kind: { type: "add" }, diff: "new" }];
  const read = (items: object[]) => codexTurnMessages({ id: turnId, status: "completed", items }, saved)
    .find(message => message.toolCalls)?.toolCalls?.[0]?.input;
  expect(read([userItem, patch])).toEqual({});
  const old = { ...userItem, content: [{ type: "text", text: "old" }] };
  expect(read([old, { ...patch, changes: current }])).toEqual({ changes: current });
  expect(read([old, { ...patch, type: "commandExecution", command: "pwd" }])).toEqual({ command: "pwd" });
});

it("repairs an imported large patch once and keeps both files across conversation serialization", async () => {
  const content = "x\n".repeat(8000);
  const changes = { "/w/a.txt": { type: "add", content }, "/w/b.txt": multiPatch["/w/from.txt"] };
  const history = await fixture([
    response("message", { id: "user", role: "user", content: [{ text: user.content }] }),
    item("file_change", "patch", { changes }),
  ]);
  const sparse = codexTurnMessages({ id: turnId, status: "completed", items: [
    userItem, { type: "fileChange", id: "patch", status: "completed" },
  ] });
  const repaired = repairCodexHistory("chat", sparse, history)!;
  expect(repaired.map(row => row.id)).toEqual(sparse.map(row => row.id));
  const restored = restoreRecordMessages(JSON.parse(JSON.stringify(recordMessages(repaired))));
  expect(restored[1]?.toolCalls?.[0]?.input).toEqual({ changes: [
    { path: "/w/a.txt", kind: { type: "add" }, diff: content },
    { ...restoredPatch[1], path: "/w/b.txt" },
  ] });
  expect(repairCodexHistory("chat", restored, history)).toBeUndefined();
});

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
  ["TERMINAL_WORKSPACE", { lastMessageId: user.id, nativeWorkspaceKey: nativeWorkspaceKey(process.cwd(), "resource") }],
  ["TERMINAL_PENDING", { pending: true, lastMessageId: assistant.id }],
  ["TERMINAL_UNLINKED", undefined],
  ["TERMINAL_HISTORY", { lastMessageId: "missing" }],
  ["TERMINAL_UNSYNCED", { lastMessageId: assistant.id }],
  ["TERMINAL_CONNECTION", { lastMessageId: user.id, nativeRoot: join(tmpdir(),"other-codex-home") }],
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

it.each([
  [false, false, false], [true, false, false], [false, true, false], [true, true, false],
  [false, false, true],
] as const)(
  "commits the terminal's tools once after handoff or confirmed interruption (active: %s, legacy: %s, lost image receipt: %s)", async (active, legacy, imageRetry) => {
  const dir = await mkdtemp(join(tmpdir(), "yomni-codex-handoff-"));
  const directory = join(dir, "sessions", "2026", "12", "16");
  await mkdir(directory, { recursive: true });
  const path = join(directory, "rollout-original.jsonl");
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
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
  const picture = { type: "image", url: "data:image/png;base64," + png };
  const prompt = imageRetry ? { ...userItem, content: [...userItem.content, picture] } : userItem;
  const file = { id: "imported", name: "image-1.png", mimeType: "image/png", size: Buffer.from(png, "base64").length };
  const upload = vi.fn(async () => [file]);
  if (imageRetry) save.mockRejectedValueOnce(new Error("binding reply lost"));
  let running: boolean = active;
  let ambiguous = false;
  const interrupt = vi.fn(() => { running = false; });
  vi.mocked(startCodexTerminalServer).mockResolvedValueOnce({
    endpoint: "ws://127.0.0.1:1", token: "fixture-token", close, subscribe: () => () => {},
    request: async <T,>(method: string, input: unknown) => {
      if (method === "turn/interrupt") {
        expect(input).toEqual({ threadId: "original", turnId });
        interrupt();
        return {} as T;
      }
      const turns = [
        { id: turnId, status: running ? "inProgress" : "interrupted", items: [prompt, assistantItem, { ...command, type: "commandExecution" }] },
        { id: "previous-turn", status: ambiguous ? "inProgress" : "completed", items: [] },
      ];
      if (legacy && method === "thread/turns/list") throw new Error("Legacy server cannot page turns");
      return ({
      "thread/loaded/list": { data: ["original"] },
      "thread/read": { thread: { id: "original", path, status: { type: running ? "active" : "idle" },
        ...(legacy && { historyMode: "legacy", turns: (input as { includeTurns: boolean }).includeTurns ? turns.reverse() : [] }),
      } },
      "thread/turns/list": { data: turns },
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
      imageCodec: { call: async () => ({ empty: false }) },
      attachmentUploads: { call: upload },
    } } as unknown as PluginContext;
    const codexThreads = new CodexThreadOwners();
    const connections = {
      acquireCodexConversation: () => relinquish,
      codexThreads,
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
      signal, "codex", { executable: "codex", name: "Codex", args: [], env:{CODEX_HOME:dir} }, [], "own");
    const other=codexThreads.open(dir);
    expect(()=>other.claim("original")).toThrow(/active Codex turn/);
    if (active) {
      await expect(launch.requestFinish?.()).rejects.toMatchObject({ code: "managed-terminal-busy" });
      expect(interrupt).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
      ambiguous = true;
      await expect(launch.requestFinish?.({ interrupt: true })).rejects.toThrow(/history/);
      expect(interrupt).not.toHaveBeenCalled();
      expect(commit).not.toHaveBeenCalled();
      ambiguous = false;
      await expect(launch.requestFinish?.({ interrupt: true })).resolves.toBe(true);
    }
    if (imageRetry) {
      await expect(launch.requestFinish?.()).rejects.toThrow("binding reply lost");
      expect(upload).toHaveBeenCalledOnce();
      expect(commit).toHaveBeenCalledOnce();
    }
    await Promise.all([launch.requestFinish?.(), launch.requestFinish?.(), launch.release?.()]);
    expect(upload).toHaveBeenCalledTimes(imageRetry ? 1 : 0);
    if (imageRetry) {
      expect(restoreRecordMessages(record.messages)[1]).toMatchObject({ content: user.content, attachments: [file] });
      expect(JSON.stringify(record.messages)).not.toContain(png);
    }
    expect(()=>other.claim("original")).not.toThrow();
    other.close();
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
      threadId: "original", lastTurnId: turnId, lastMessageId: "codex-image-result", nativeRoot:dir,
      nativeWorkspaceKey: nativeWorkspaceKey(dir),
    }));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it.each([
  ["file:///C:/workspace/src", "D:\\tmp\\test.rs", "D:/tmp/test.rs"],
  ["file:///C:/workspace/src", "..\\tests/file.rs", "C:/workspace/tests/file.rs"],
  ["file:///workspace", "literal\\name", "/workspace/literal\\name"],
  ["D:\\repo\\src", "..\\中文\\a.txt", "D:/repo/中文/a.txt"],
  ["file:///repo%20name/src", "../test", "/repo name/test"],
  ["file://host/share/folder", "lib/a.ts", "//host/share/folder/lib/a.ts"],
])("keeps one parsed Codex read and its original command across a record round trip %#", async (cwd, path, expected) => {
  const history = await fixture([
    item("CommandExecution", "load", {
      command: ["cat", path], cwd, parsed_cmd: [{ type: "read", cmd: "cat " + path, path }],
      status: "completed", exit_code: 0, aggregated_output: "contents\n",
    }),
  ]);
  const restored = restoreRecordMessages(recordMessages(history.get(turnId)!));
  expect(restored[0]?.toolCalls?.[0]).toMatchObject({
    name: "cli.commandExecution", id: "codex:load",
    input: { displayCommand: "cat " + path },
    cliActivity: { kind: "file-read", path: expected },
  });
  expect(restored[1]).toMatchObject({ content: "contents\n", outcome: "completed", toolCallId: "codex:load" });
});

it.each([
  ["ambiguous drive", "C:/repo", [{ type: "read", path: "D:other" }]],
  ["invalid path", "/project", [{ type: "read", path: "x\0y" }]],
  ["multiple actions", "/project", [{ type: "read", path: "file" }, { type: "unknown" }]],
  ["no working directory", undefined, [{ type: "read", path: "file" }]],
  ["invalid action list", "/project", {}],
  ["unclassified", "/project", [{ type: "unknown", cmd: "cat file" }]],
  ["non-local URL", "https://example.test", [{type: "read",path:"file"}]],
])("keeps a Codex command instead of guessing a file for %s", async (_case, cwd, parsed_cmd) => {
  const history = await fixture([item("CommandExecution", "load", {
    command: ["cat", "file"], cwd, parsed_cmd, status: "completed",
  })]);
  const call = history.get(turnId)?.[0]?.toolCalls?.[0];
  expect(call?.name).toBe("cli.commandExecution");
  expect(call?.cliActivity).toBeUndefined();
});

it("preserves argv boundaries and masks credential-shaped data across Codex history inputs", async () => {
  const argv = [
    [], [""], ["a'b"], ["a\\b"], ["é"], ["^^"], ["a\0b"], ["Bearer abcdefghijklmnop"],
    ["éBearer abcdefghijklmnop"], ["sk-abcdefghijklmnopqrst"], ["AKIAABCDEFGHIJKLMNOP"],
    ["token=abcdefgh"], ["token\u0085=abcdefgh"], ["Bearer\u00a0abcdefghijklmnop"],
    ["printf", "one two", "three"], ["Bearer", "abcdefghijklmnop"],
    ["abc^a", "a'b^c", "ab^cd^ef", "x$y'z"],
  ];
  const history = await fixture([
    ...argv.map((command, i) => item("CommandExecution", "exec" + i, { command, status: "completed" })),
    item("SubAgentActivity", "opaque"), item("Extension", "extension", { kind: "clock.sleep" }),
  ]);
  const calls = history.get(turnId)!.flatMap(message => message.toolCalls ?? []);
  expect(calls.map(c => (c.input as {command: string}).command)).toEqual([
    "", "''", "\"a'b\"", "\"a\\\\b\"", "'é'", "'^''^'", "<command included NUL byte>",
    "'Bearer [REDACTED_SECRET]'", "'éBearer abcdefghijklmnop'", "[REDACTED_SECRET]", "[REDACTED_SECRET]",
    "'token=[REDACTED_SECRET]'", "'token\u0085=[REDACTED_SECRET]'", "'Bearer\u00a0abcdefghijklmnop'",
    "printf 'one two' three", "Bearer [REDACTED_SECRET]",
    "abc'^a' \"a'b\"'^c' ab'^cd''^ef' 'x$y'\"'z\"",
  ]);
  const [rpc] = codexTurnMessages({ id: turnId, status: "completed", items: [{
    type: "commandExecution", id: "p", command: "echo password=abcdefgh", status: "completed",
    commandActions: [{type: "unknown", command: "echo Bearer abcdefghijklmnop"}],
  }] });
  expect(rpc?.toolCalls?.[0]?.input).toEqual({
    command: "echo password=[REDACTED_SECRET]", displayCommand: "echo Bearer [REDACTED_SECRET]",
  });
});
