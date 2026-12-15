import { EventEmitter } from "node:events";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { PassThrough, Writable } from "node:stream";
import { it, expect, vi } from "vitest";
import type { ModelRequest } from "@yomni/contracts";
import type { ThreadBinding } from "../src/adapter";
import { ClaudeRuntime } from "../src/protocols/claude-runtime";

type Frame = Record<string, unknown>;
const thread = "da7f2945-3b57-4ca7-9710-571ddccb5493";
const missing = "No conversation found with session ID: " + thread;
const prior = { threadId: thread, lastMessageId: "old" };
const success = { type: "result", subtype: "success", session_id: thread };
const refusal = {
  type: "result",
  subtype: "error_during_execution",
  session_id: thread,
  is_error: true,
  num_turns: 0,
  errors: [missing],
};
function scenario(options: {
  pre?: Frame;
  initError?: string;
  duringSave?: Frame;
  response?: (uuid: string) => Frame[];
  stop?: Frame[];
  fixed?: boolean;
}) {
  let stored: ThreadBinding | undefined = {
    ...prior,
    ...(options.fixed && { requireSameThread: true }),
  };
  const inputs: Frame[] = [];
  const launches: string[][] = [];
  const controller = new AbortController();
  let emit: (event: Frame) => void;
  const spawn = (_: string, args: readonly string[]) => {
    const child = new EventEmitter() as ChildProcessWithoutNullStreams;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => true;
    const first = launches.length === 0;
    launches.push([...args]);
    emit = (event) => {
      (child.stdout as PassThrough).write(JSON.stringify(event) + "\n");
    };
    child.stdin = new Writable({
      write(chunk, _, done) {
        const f = JSON.parse(String(chunk));
        const ack = (result: Frame) =>
          emit({
            type: "control_response",
            response: {
              request_id: f.request_id,
              subtype: "success",
              ...result,
            },
          });
        if (f.request?.subtype === "initialize") {
          if (first && options.pre) emit(options.pre);
          if (first && options.initError)
            ack({ subtype: "error", error: options.initError });
          else ack({ response: {} });
        }
        if (f.type === "user") {
          inputs.push(f);
          if (first && options.stop) controller.abort();
          else if (first && options.response)
            options.response(f.uuid).forEach(emit);
          else emit({ ...success, session_id: f.session_id });
        }
        if (f.request?.subtype === "interrupt") {
          ack({ response: { still_queued: [] } });
          options.stop?.forEach(emit);
          child.emit("close");
        }
        done();
      },
    });
    return child;
  };
  const restore = vi.fn(
    async (_id: string, next: ThreadBinding, previous?: ThreadBinding) => {
      expect(stored).toEqual(next);
      stored = previous;
    },
  );
  const runtime = new ClaudeRuntime(
    "fixture",
    {
      load: async () => stored,
      save: async (_, value) => {
        stored = value;
        if (launches.length === 1 && value.pending && options.duringSave)
          emit(options.duringSave);
      },
      restoreUnsent: restore,
      approve: async () => false,
    },
    { profileId: "profile", model: "example", reasoningEffort: "none" },
    spawn,
  );
  const run = async (stopOnChildFlush = false) => {
    const output = [];
    for await (const event of runtime.run({
      sessionId: "chat",
      runId: "current",
      signal: controller.signal,
      tools: [],
      messages: [
        { id: "old", role: "user", content: "past", createdAt: "" },
        { id: "now", role: "user", content: "current", createdAt: "" },
      ],
    } as unknown as ModelRequest)) {
      output.push(event);
      if (stopOnChildFlush && event.type === "activity-message" && event.done)
        break;
    }
    return output;
  };
  return { run, inputs, launches, restore, stored: () => stored };
}
it.each(["pre", "duringSave"])(
  "refuses a terminal frame before the prompt (%s)",
  async (point) => {
    const f = scenario({ [point]: success });
    await expect(f.run()).rejects.toThrow();
    expect(f.inputs).toHaveLength(0);
    expect(f.stored()).toEqual(prior);
  },
);
it.each(["pre", "duringSave", "initError"])(
  "can import the transcript once after a proven missing resume target at %s",
  async (point) => {
    const f = scenario({ [point]: point === "initError" ? missing : refusal });
    expect((await f.run()).at(-1)?.type).toBe("completed");
    expect(f.launches).toHaveLength(2);
    expect(f.inputs).toHaveLength(1);
    expect(JSON.stringify(f.inputs)).toContain("past");
  },
);
it.each([
  "different-id",
  "unrelated",
  "work",
  "uuid",
  "resumption",
  "child-error",
  "started",
  "targeted",
  "untyped",
])(
  "never duplicates an already submitted input when a result mentions missing history (%s)",
  async (reason) => {
    const f = scenario({
      response: (uuid) => {
        if (reason === "child-error")
          return [{ ...refusal, parent_tool_use_id: "child" }, success];
        if (reason === "started")
          return [
            {
              type: "command_lifecycle",
              command_uuid: uuid,
              state: "started",
              session_id: thread,
            },
            refusal,
          ];
        return [
          {
            ...refusal,
            ...{
              "different-id": {
                errors: [
                  missing.replace(
                    thread,
                    "00000000-0000-0000-0000-000000000000",
                  ),
                ],
              },
              unrelated: { errors: ["remote terminal session not found"] },
              work: { num_turns: 1 },
              uuid: { user_message_uuid: uuid },
              resumption: { resume_reason: "continue" },
              targeted: { session_id: "unrelated" },
              untyped: { num_turns: undefined, errors: [], result: missing },
            }[reason],
          },
        ];
      },
    });
    if (reason === "child-error")
      expect((await f.run()).at(-1)?.type).toBe("completed");
    else {
      await expect(f.run()).rejects.toThrow();
      expect(f.stored()?.pending).toBe(true);
    }
    expect(f.inputs).toHaveLength(1);
    expect(f.launches).toHaveLength(1);
  },
);
it.each(["child", ""])(
  "a nested completion cannot conceal a root failure (%s)",
  async (parent) => {
    const f = scenario({
      response: () => [
        { ...success, parent_tool_use_id: parent },
        { ...refusal, num_turns: 1, errors: ["other failure"] },
      ],
    });
    await expect(f.run()).rejects.toThrow();
    expect(f.stored()?.pending).toBe(true);
  },
);
it("a nested interruption is not a root stop receipt", async () => {
  const f = scenario({
    stop: [
      {
        ...success,
        parent_tool_use_id: "child",
        terminal_reason: "aborted_tools",
      },
    ],
  });
  await expect(f.run()).rejects.toThrow();
  expect(f.stored()?.pending).toBe(true);
});
it("reads through a nested completion to the actual root interruption", async () => {
  const f = scenario({
    stop: [
      { ...success, parent_tool_use_id: "child" },
      { ...success, terminal_reason: "aborted_tools" },
    ],
  });
  await expect(f.run()).rejects.toThrow();
  expect(f.stored()).toMatchObject({ threadId: thread, lastMessageId: "now" });
  expect(f.stored()?.pending).toBeUndefined();
});
it("will not import history on a fixed native session", async () => {
  const f = scenario({ fixed: true, pre: refusal });
  await expect(f.run()).rejects.toThrow();
  expect(f.inputs).toEqual([]);
  expect(f.launches).toHaveLength(1);
});

const delta = (text: string, parent?: string) => ({
  type: "stream_event",
  session_id: thread,
  parent_tool_use_id: parent,
  event: { type: "content_block_delta", delta: { type: "text_delta", text } },
});
it("keeps interleaved child messages out of the root snapshot and records each child independently", async () => {
  const f = scenario({
    response: () => [
      delta("root"),
      delta("alpha", "a"),
      delta("beta", "b"),
      {
        type: "assistant",
        session_id: thread,
        parent_tool_use_id: "a",
        message: {
          content: [
            { type: "text", text: "alpha done" },
            {
              type: "tool_use",
              id: "tool-1",
              name: "Read",
              input: { file_path: "file" },
            },
          ],
        },
      },
      {
        type: "stream_event",
        session_id: thread,
        parent_tool_use_id: "b",
        event: { delta: { type: "thinking_delta", thinking: "progress" } },
      },
      { ...success, parent_tool_use_id: "b" },
      {
        type: "assistant",
        session_id: thread,
        message: { content: [{ type: "text", text: "root answer" }] },
      },
      success,
    ],
  });
  const events = await f.run();
  expect(
    events.flatMap((e) => (e.type === "text-delta" ? [e.text] : [])).join(""),
  ).toBe("root answer");
  expect(events.some((e) => e.type === "thinking-delta")).toBe(false);
  expect(
    events.some((e) => e.type === "external-tool" && e.id === "tool-1"),
  ).toBe(true);
  const activity = events.filter(
    (e) => e.type === "activity-message" && e.done,
  );
  expect(activity).toMatchObject([
    { kind: "commentary", text: "alpha done" },
    { kind: "commentary", text: "beta" },
    { kind: "reasoning", text: "progress" },
  ]);
  expect(new Set(activity.map((e) => ("id" in e ? e.id : ""))).size).toBe(3);
});
it("closes child progress on root completion and starts a separate entry at message_start", async () => {
  const f = scenario({
    response: () => [
      delta("first", "a"),
      {
        type: "stream_event",
        session_id: thread,
        parent_tool_use_id: "a",
        event: { type: "message_start" },
      },
      delta("next", "a"),
      success,
    ],
  });
  const events = await f.run();
  expect(
    events.flatMap((e) =>
      e.type === "activity-message" && e.done ? [e.text] : [],
    ),
  ).toEqual(["first", "next"]);
  expect(events.at(-1)?.type).toBe("completed");
});
it("persists root success even when the consumer leaves during the final child flush", async () => {
  const f = scenario({ response: () => [delta("tail", "a"), success] });
  const events = await f.run(true);
  expect(events.at(-1)).toMatchObject({ type: "activity-message", done: true });
  expect(f.stored()?.lastMessageId).toBe("now");
  expect(f.stored()?.pending).toBeUndefined();
});
it("does not treat a queued lifecycle receipt as a missing conversation refusal", async () => {
  const f = scenario({
    response: (uuid) => [
      {
        type: "command_lifecycle",
        session_id: thread,
        command_uuid: uuid,
        state: "queued",
      },
      refusal,
    ],
  });
  await expect(f.run()).rejects.toThrow();
  expect(f.inputs).toHaveLength(1);
});
