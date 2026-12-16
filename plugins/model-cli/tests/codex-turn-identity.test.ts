import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { expect, it, onTestFinished, vi } from "vitest";
import type { ChatMessage } from "@yomni/contracts";
import type { ConversationRecordCommit } from "@yomni/contracts/conversation-records";
import type {
  PluginContext,
  ServiceCallContext,
} from "@yomni/contracts/plugin";
import {
  recordMessages,
  restoreRecordMessages,
} from "@yomni/plugin-sdk/conversation-records";
import { startCodexTerminalServer } from "../src/adapters/codex-terminal-server";
import { prepareCodexTerminalHandoff } from "../src/codex-terminal-handoff";
import type { ConnectionService } from "../src/connection-service";
import { CodexThreadOwners } from "../src/codex-thread-ownership";
import {
  codexTurnMessages,
  readCodexHistory,
  repairCodexHistory,
} from "../src/protocols/codex-history-items";

vi.mock("../src/adapters/codex-terminal-server", { spy: true });
const signal = new AbortController().signal;
const turns = ["first", "second", "third"].map((name, i) => ({
  id: "turn-" + i,
  status: i === 1 ? "interrupted" : "completed",
  items: [
    {
      type: "userMessage",
      id: "user",
      content: [{ type: "text", text: "request " + name }],
    },
    {
      type: "commandExecution",
      id: "cmd",
      command: "echo " + name,
      status: "completed",
      aggregatedOutput: "output " + name,
      exitCode: 0,
    },
    { type: "agentMessage", id: "msg_0", text: name + " answer" },
  ],
}));
async function rollout(compressed: boolean) {
  const home = await mkdtemp(join(tmpdir(), "codex-reuse-"));
  onTestFinished(() => rm(home, { recursive: true, force: true, maxRetries: 4 }));
  const dir = join(home, "sessions", "2026", "12", "16");
  await mkdir(dir, { recursive: true });
  const path = join(dir, "rollout-thread.jsonl");
  const text =
    [
      { type: "session_meta", payload: { id: "thread" } },
      ...turns.flatMap((t) => {
        const event = (type: string, item?: object) => ({
          type: "event_msg",
          payload: { type, turn_id: t.id, item },
        });
        return [
          event("task_started"),
          ...t.items.map((item) => event("item_completed", item)),
          event(t.status === "interrupted" ? "turn_aborted" : "task_complete"),
        ];
      }),
    ]
      .map((item) => JSON.stringify(item))
      .join("\n") + "\n";
  await writeFile(
    path + (compressed ? ".zst" : ""),
    compressed ? zstdCompressSync(Buffer.from(text)) : text,
  );
  return { home, path };
}
function verify(messages: ChatMessage[]) {
  expect(messages.map((m) => m.content)).toEqual([
    "request first",
    "",
    "output first",
    "first answer",
    "request second",
    "",
    "output second",
    "second answer",
    "",
    "request third",
    "",
    "output third",
    "third answer",
  ]);
  expect(new Set(messages.map((m) => m.id)).size).toBe(messages.length);
  const calls = messages.flatMap((m) => m.toolCalls?.map((c) => c.id) ?? []);
  expect(new Set(calls).size).toBe(3);
  expect(
    messages.filter((m) => m.role === "tool").map((m) => m.toolCallId),
  ).toEqual(calls);
  expect(messages[8]?.runInterruption?.startMessageId).toBe(messages[4]!.id);
  expect(messages[3]!.id).toBe("codex-msg_0");
}
it.each([false, true])(
  "preserves reused native item IDs and local links on repeated imports (compressed=%s)",
  async (compressed) => {
    const { path } = await rollout(compressed);
    const history = await readCodexHistory(path, "thread", signal);
    const raw = [...history.values()].flat();
    const messages = restoreRecordMessages(recordMessages(raw));
    verify(messages);
    expect([...(await readCodexHistory(path, "thread", signal))]).toEqual([
      ...history,
    ]);
    expect(repairCodexHistory("chat", messages, history)).toBeUndefined();
  },
);

it.each(["prior", "retry", "missing-log", "paged", "overlap", "stuck",
  "legacy", "legacy-read", "legacy-wrong", "legacy-duplicate", "legacy-truncated", "legacy-no-items",
  "foreign-home", "replaced-log", "missing-file", "wrong-thread", "foreign-page", "conflicting-page", "malformed-cursor"])(
  "does not lose a reply across terminal handoff (%s)",
  async (mode) => {
    const { home, path } = await rollout(false);
    const replaced = join(home, "sessions", "2026", "12", "16", "rollout-replaced.jsonl");
    if (mode === "replaced-log")
      await writeFile(replaced, JSON.stringify({ type: "session_meta", payload: { id: "other" } }) + "\n");
    const invalid = mode === "foreign-home" ? (await rollout(false)).path
      : mode === "replaced-log" || mode === "missing-file" ? replaced : undefined;
    const first = codexTurnMessages(turns[0]!);
    let record = {
      projectId: "p",
      id: "chat",
      revision: 1,
      messages: recordMessages(first),
    };
    const write = vi.fn(async (_: string, input: ConversationRecordCommit) => {
      expect(input.expectedRevision).toBe(record.revision);
      record = {
        ...record,
        revision: record.revision + 1,
        messages: input.messages ?? [
          ...record.messages,
          ...(input.appendMessages ?? []),
        ],
      };
      return record;
    });
    const host = {
      signal,
      services: {
        workspaceContext: { call: async () => ({ path: home }) },
        recordsQuery: { call: async () => record },
        recordsWrite: { call: write },
      },
    } as unknown as PluginContext;
    const save = vi.fn(async (..._args: unknown[]) => {});
    if (mode === "retry")
      save.mockRejectedValueOnce(new Error("binding write failed"));
    const connections = {
      acquireCodexConversation: () => () => {},
      codexThreads: new CodexThreadOwners(),
      store: {
        get: async () => ({ models: ["fixture"] }),
        saveConversationBinding: save,
        loadConversationBinding: async () => ({
          threadId: "thread",
          lastMessageId: first.at(-1)!.id,
          lastTurnId: turns[0]!.id,
          codexApproval: "never",
        }),
      },
      codexWindowsSandbox: async () => undefined,
    } as unknown as ConnectionService;
    let stuck = mode === "stuck";
    let broken = !!invalid || ["legacy-wrong", "legacy-duplicate", "legacy-truncated", "legacy-no-items",
      "wrong-thread", "foreign-page", "conflicting-page", "malformed-cursor"].includes(mode);
    const legacy = mode.startsWith("legacy");
    let pageReads = 0;
    vi.mocked(startCodexTerminalServer).mockResolvedValueOnce({
      endpoint: "ws://127.0.0.1:1",
      token: "fixture",
      close: async () => {},
      subscribe: () => () => {},
      request: async <T>(method: string, params: any) => {
        if (method === "thread/loaded/list") return { data: ["thread"] } as T;
        if (method === "thread/read")
          return {
            thread: {
              id: broken && (mode === "wrong-thread" || (mode === "legacy-wrong" && params.includeTurns)) ? "wrong" : "thread",
              ...(legacy ? { historyMode: "legacy",
                turns: mode === "legacy" || params.includeTurns
                  ? broken && mode === "legacy-duplicate" ? [...turns,turns[2]]
                    : broken && mode === "legacy-truncated" ? turns.slice(1)
                    : broken && mode === "legacy-no-items" ? [...turns.slice(0,2),{...turns[2],items:undefined}]
                    : turns
                  : [] } : {}),
              status: { type: "idle" },
              ...(mode === "missing-log" ? {} : { path: broken && invalid ? invalid : path }),
            },
          } as T;
        if (method === "thread/turns/list" && legacy) throw new Error("Legacy server cannot page turns");
        if (method === "thread/turns/list" && broken) {
          if (mode === "foreign-page") return {threadId:"wrong",data:[...turns].reverse()} as T;
          if (mode === "malformed-cursor") return {nextCursor:5,data:[...turns].reverse()} as T;
          if (mode === "conflicting-page")
            return {data:[turns[2],{...turns[2],items:[]},turns[1],turns[0]]} as T;
        }
        if (method === "thread/turns/list" && stuck) {
          if (++pageReads > 2)
            throw new Error("unexpected repeated cursor request");
          return { data: [turns[2]], nextCursor: "loop" } as T;
        }
        if (method === "thread/turns/list")
          return (
            mode === "paged" || mode === "overlap"
              ? params.cursor
                ? {
                    data: [
                      ...(mode === "overlap" ? [turns[2]] : []),
                      turns[1],
                      turns[0],
                    ],
                  }
                : { data: [turns[2]], nextCursor: "next" }
              : { data: [...turns].reverse() }
          ) as T;
        throw new Error(method);
      },
    });
    const launch = await prepareCodexTerminalHandoff(
      host,
      connections,
      { profileId: "profile", model: "fixture", reasoningEffort: "none" },
      { sessionId: "chat", projectId: "p", signal } as ServiceCallContext,
      signal,
      "codex",
      {
        executable: "codex",
        name: "Codex",
        args: [],
        env: { CODEX_HOME: home },
      },
      ["--no-alt-screen", "--no-daemon", "--", "--no-daemon"],
      "own",
    );
    try {
      expect(launch.args).toContain("--remote");
      // Only a standalone launch option conflicts. Literal prompt arguments are preserved.
      expect(launch.args.slice(-3)).toEqual(["--no-alt-screen", "--", "--no-daemon"]);
      expect(launch.args.slice(0, -3)).not.toContain("--no-daemon");
      if (broken) {
        await expect(launch.requestFinish?.()).rejects.toThrow(/history|thread/i);
        expect(write).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
        broken = false;
      }
      if (stuck) {
        await expect(launch.requestFinish?.()).rejects.toThrow(
          /history is incomplete/,
        );
        expect(pageReads).toBe(2);
        expect(write).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
        stuck = false;
      }
      if (mode === "retry")
        await expect(launch.requestFinish?.()).rejects.toThrow(
          "binding write failed",
        );
      await launch.requestFinish?.();
    } finally {
      await launch.release?.();
    }
    const messages = restoreRecordMessages(record.messages);
    verify(messages);
    expect(write).toHaveBeenCalledOnce();
    expect(save.mock.calls.at(-1)?.[3]).toMatchObject({
      lastMessageId: messages.at(-1)?.id,
      lastTurnId: "turn-2",
    });
    const disk = [
      ...(await readCodexHistory(path, "thread", signal)).values(),
    ].flat();
    expect(messages.map((m) => m.id)).toEqual(disk.map((m) => m.id));
  },
);
