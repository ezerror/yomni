import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import type { AgentEvent, ModelRequest } from "@yomni/contracts";
import { piHistoryMessages } from "../../src/pi/history-adoption";
import { historyKey, toNative } from "../../src/pi/native-messages";
import { NativePiRuntime } from "../../src/pi/native-runtime";
import { PiPackageStore } from "../../src/pi/package-store";

const start = {
  type: "message_start",
  message: { role: "assistant", provider: "other" },
};
const update = (type: string, contentIndex: number, value: string) => ({
  type: "message_update",
  assistantMessageEvent: {
    type,
    contentIndex,
    ...(type.endsWith("_end") ? { content: value } : { delta: value }),
  },
});
const end = (content: unknown, provider = "other") => ({
  type: "message_end",
  message: { role: "assistant", provider, content, stopReason: "stop" },
});

async function replay(frames: unknown[], events: AgentEvent[] = []) {
  const storage = await mkdtemp(join(tmpdir(), "pi-blocks-"));
  const file = join(storage, "fixture.mjs");
  await writeFile(
    file,
    `
    import { createInterface } from "node:readline";
    const emit = data => console.log(JSON.stringify(data));
    for await(const line of createInterface({input: process.stdin})) {
      const {id,type} = JSON.parse(line);
      emit({type:"response", id, success:true, data:{}});
      if(type==="prompt") {
        for(const event of ${JSON.stringify(frames)}) emit(event);
        emit({type:"agent_settled"});
      }
    }
  `,
  );
  const packages = new PiPackageStore(
    join(storage, "native"),
    async () => file,
    () => join(storage, "cli"),
  );
  const runtime = new NativePiRuntime(
    {
      model: {
        async *stream() {
          throw new Error("unexpected model request");
        },
      },
    },
    {
      storage,
      assets: resolve("assets/pi"),
      packages,
      approve: async () => false,
      interaction: async () => undefined,
    },
  );
  const output = { text: "", thinking: "" };
  const request: ModelRequest = {
    sessionId: "pi" as ModelRequest["sessionId"],
    runId: "blocks" as ModelRequest["runId"],
    tools: [],
    signal: AbortSignal.timeout(5000),
    messages: [
      {
        id: "u",
        role: "user",
        content: "test",
        createdAt: new Date().toISOString(),
      },
    ],
  };
  for await (const e of runtime.run(request)) {
    events.push(e);
    if (e.type === "text-delta") output.text += e.text;
    if (e.type === "thinking-delta") output.thinking += e.text;
  }
  return output;
}
it.each(["edit", "write"])(
  "keeps a single Pi %s tool result when there is no patch",
  async (name) => {
    const events: AgentEvent[] = [];
    const args =
      name === "edit"
        ? { path: "src/a.ts", edits: [{ oldText: "before", newText: "after" }] }
        : { path: "src/b.ts", content: "line" };
    const content = [
      { type: "text", text: name === "edit" ? "Edited" : "EACCES" },
    ];
    const isError = name === "write";
    const tool = { toolCallId: "a", toolName: name };
    const output = await replay(
      [
        start,
        end([{ type: "toolCall", id: "a", name, arguments: args }]),
        { type: "tool_execution_start", ...tool, args },
        { type: "tool_execution_end", ...tool, result: { content }, isError },
        {
          type: "message_end",
          message: { role: "toolResult", ...tool, content, isError },
        },
        start,
        end("final"),
      ],
      events,
    );
    expect(output.text).toBe("final");
    expect(events.filter((e) => e.type === "tool-started")).toMatchObject([
      { call: { id: "a", name, input: args } },
    ]);
    expect(events.filter((e) => e.type === "tool-finished")).toMatchObject([
      {
        message: {
          toolCallId: "a",
          content: content[0]!.text,
          outcome: isError ? "failed" : "completed",
        },
      },
    ]);
    expect(events.filter((e) => e.type === "messages")).toMatchObject([
      { messages: [{ role: "assistant" }, { role: "tool", toolCallId: "a" }] },
    ]);
  },
);
it("keeps the late tail of the first of 160 open blocks beside its own text", async () => {
  const texts = Array.from({ length: 160 }, (_, i) => String(i));
  expect(
    (
      await replay([
        start,
        ...texts.map((t, i) => update("text_delta", i, t)),
        update("text_delta", 0, "!"),
        end([]),
      ])
    ).text,
  ).toBe(["0!", ...texts.slice(1)].join("\n"));
});
it("recovers end-only text and reasoning and completed tails without duplicate snapshots", async () => {
  expect(
    await replay([
      start,
      update("thinking_end", 0, "thought"),
      update("text_delta", 1, "a"),
      update("text_end", 1, "ab"),
      end([
        { type: "thinking", thinking: "thought" },
        { type: "text", text: "ab" },
        { type: "text", text: "last" },
      ]),
    ]),
  ).toEqual({ text: "ab\nlast", thinking: "thought" });
});
it("accepts a native final message without any deltas", async () => {
  expect((await replay([start, end("answer")])).text).toBe("answer");
});
it("holds a later closed block until the first one is ready", async () => {
  expect(
    await replay([
      start,
      update("text_start", 0, ""),
      update("text_delta", 1, "last"),
      update("text_end", 1, "last!"),
      update("thinking_end", 2, "note"),
      update("text_delta", 0, "first"),
      update("text_end", 0, "first!"),
      update("text_end", 1, "last!"),
      update("text_delta", -1, "invalid"),
      end([]),
    ]),
  ).toEqual({ text: "first!\nlast!", thinking: "note" });
});
it("keeps final-only snapshots when there was no start and resets indices per message", async () => {
  expect(
    (await replay([end("a"), start, update("text_delta", 0, "b"), end("b")]))
      .text,
  ).toBe("ab");
});
it("reconciles partial text, ignores tool arguments and leaves Yomni bridge output to its owner", async () => {
  expect(
    await replay([
      start,
      update("text_delta", 0, "na"),
      update("toolcall_delta", 1, "hidden"),
      end([{ type: "text", text: "native" }]),
      {
        type: "message_start",
        message: { role: "assistant", provider: "yomni" },
      },
      update("text_end", 0, "duplicate"),
      end("duplicate", "yomni"),
    ]),
  ).toEqual({ text: "native", thinking: "" });
});

const patch = "--- src/a.ts\n+++ src/a.ts\n@@ -2,1 +2,1 @@\n-a\n+b\n";

it("pairs out-of-order Pi edit and write changes without altering tool calls or native history", async () => {
  const first = { toolCallId: "edit-1", toolName: "edit" };
  const second = { toolCallId: "write-2", toolName: "write" };
  const edit = { path: "src/a.ts", edits: [{ oldText: "a", newText: "b" }] };
  const write = { path: "src/b.ts", content: "one\ntwo" };
  const calls = [first, second].map((item, i) => ({
    type: "toolCall", id: item.toolCallId, name: item.toolName, arguments: i ? write : edit,
  }));
  const done = (tool: typeof first, text: string) => ({
    type: "message_end", message: { role: "toolResult", ...tool, content: [{ type: "text", text }] },
  });
  const events: AgentEvent[] = [];
  await replay([
    start, end(calls),
    { type: "tool_execution_start", ...first, args: edit },
    { type: "tool_execution_start", ...second, args: write },
    { type: "tool_execution_end", ...first, result: { details: { patch } } },
    { type: "tool_execution_end", ...second, result: { content: [] } },
    done(second, "Wrote"), done(first, "Edited"), start, end("done"),
  ], events);
  const edits = events.flatMap(e => e.type === "tool-finished" ? [e.message] : []);
  expect(edits).toMatchObject([
    { toolCallId: second.toolCallId, content: "Wrote", toolFileChange: { path: write.path, after: write.content } },
    { toolCallId: first.toolCallId, content: "Edited", toolFileChange: { path: edit.path, patch } },
  ]);
  const saved = events.flatMap(e => e.type === "messages" ? [...e.messages] : []);
  expect(saved).toHaveLength(3);
  expect(saved[0]?.toolCalls?.map(t => t.input)).toEqual([edit, write]);
  expect(saved.slice(1)).toEqual([edits[1], edits[0]]);
  const reopened = piHistoryMessages(saved.map((m, i) => ({
    id: String(i), parentId: i ? String(i - 1) : null, type: "message",
    message: toNative(m, i === 1 ? "edit" : "write"),
  })));
  expect(reopened.map(m => m.toolFileChange)).toEqual(saved.map(m => m.toolFileChange));
  expect(historyKey(saved)).toBe(historyKey(reopened));
});

it.each([
  ["line cap", "a\n".repeat(16 * 1024), true],
  ["excess lines", "a\n".repeat(16 * 1024 + 1), false],
  ["character cap", "a".repeat(64 * 1024), true],
  ["excess characters", "a".repeat(64 * 1024 + 1), false],
  ["empty file", "", true],
] as const)("bounds Pi history write previews at %s", (_scenario, content, shown) => {
  const path = "a file.txt";
  const result = piHistoryMessages([
    { id: "a", parentId: null, type: "message", message: { role: "assistant", content: [
      { type: "toolCall", name: "write", id: "a", arguments: {path, content} },
    ] } },
    { id: "b", parentId: "a", type: "message", message: {
      role: "toolResult", toolCallId: "a", toolName: "write", content: "written",
    } },
  ])[1]!;
  expect(result.content).toBe("written");
  expect(result.toolFileChange).toEqual(shown ? { path, after: content } : undefined);
});

it("never gives failed, mismatched or missing Pi results a file change", () => {
  const assistant = { role: "assistant", content: [
    { type: "toolCall", id: "x", name: "edit", arguments: { path: "a.ts" } },
  ] };
  const tool = { role: "toolResult", toolCallId: "x", toolName: "edit", content: "report", details: { patch } };
  const results = piHistoryMessages([
    assistant, { ...tool, isError: true }, tool,
    assistant, { ...tool, toolName: "write" },
    assistant, { ...tool, details: {diff: "plain"} },
    assistant, { role: "user", content: "next" }, tool,
  ].map((message,i) => ({ type: "message", id: String(i), parentId: null, message })));
  expect(results.every(m => !m.toolFileChange)).toBe(true);
});
