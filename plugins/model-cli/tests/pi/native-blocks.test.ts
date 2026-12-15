import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import type { AgentEvent, ModelRequest } from "@yomni/contracts";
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
