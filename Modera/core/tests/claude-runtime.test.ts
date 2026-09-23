import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { expect, it } from "vitest";
import type { ModelRequest } from "@modera/contracts";
import { ClaudeRuntime } from "../apps/desktop/src/main/connections/protocols/claude-runtime";
import { ClaudeChannel } from "../apps/desktop/src/main/connections/protocols/claude-channel";
import type { ThreadBinding } from "../apps/desktop/src/main/connections/adapter";
function fixture(permission = false) {
  const invocations: Array<{ args: readonly string[]; message: any }> = [];
  const decisions: any[] = [];
  let kills = 0;
  const spawn = (_: string, args: readonly string[]) => {
    const child = new EventEmitter() as ChildProcessWithoutNullStreams;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    const emit = (event: unknown) =>
      (child.stdout as PassThrough).write(JSON.stringify(event) + "\n");
    const finish = () => {
      emit({
        type: "stream_event",
        event: { delta: { type: "text_delta", text: "answer" } },
      });
      emit({
        type: "assistant",
        message: { content: [{ type: "text", text: "answer" }] },
      });
      emit({
        type: "result",
        subtype: "success",
        session_id: "claude-session",
      });
    };
    child.stdin = new Writable({
      write(chunk, _, done) {
        for (const line of String(chunk).trim().split("\n")) {
          const message = JSON.parse(line);
          invocations.push({ args, message });
          if (message.type === "control_request")
            emit({
              type: "control_response",
              response: {
                subtype: "success",
                request_id: message.request_id,
                response: {
                  models: [
                    {
                      value: "sonnet",
                      displayName: "Sonnet",
                      supportsEffort: true,
                      supportedEffortLevels: ["low", "max"],
                    },
                  ],
                },
              },
            });
          if (message.type === "user") {
            if (permission)
              emit({
                type: "control_request",
                request_id: "approval",
                request: {
                  subtype: "can_use_tool",
                  tool_name: "Write",
                  input: { path: "a.txt" },
                },
              });
            else finish();
          }
          if (message.type === "control_response") {
            decisions.push(message.response.response);
            finish();
          }
        }
        done();
      },
    });
    child.kill = () => {
      kills++;
      return true;
    };
    return child;
  };
  return { spawn, invocations, decisions, kills: () => kills };
}
const input = {
  sessionId: "chat",
  runId: "run",
  signal: new AbortController().signal,
  tools: [],
  messages: [{ id: "1", role: "user", content: "hello", createdAt: "" }],
} as unknown as ModelRequest;
it("discovers CLI-native models and effort levels without submitting a user prompt", async () => {
  const f = fixture();
  const channel = new ClaudeChannel("fixture", [], undefined, f.spawn);
  try {
    expect(
      (await channel.initialize()).models?.[0]?.supportedEffortLevels,
    ).toEqual(["low", "max"]);
    expect(
      f.invocations.every((i) => i.message.type === "control_request"),
    ).toBe(true);
  } finally {
    channel.close();
  }
});
it("streams without duplicate text, passes native effort and resumes the CLI session", async () => {
  const f = fixture();
  let binding: ThreadBinding | undefined;
  const runtime = new ClaudeRuntime(
    "claude",
    {
      load: async () => binding,
      save: async (_, next) => {
        binding = next;
      },
      approve: async () => false,
    },
    {
      profileId: "profile",
      model: "sonnet",
      reasoningEffort: "none",
      cliReasoning: "max",
    },
    f.spawn,
  );
  const events = [];
  for await (const event of runtime.run(input)) events.push(event);
  expect(events).toEqual([
    { type: "text-delta", text: "answer" },
    { type: "completed" },
  ]);
  for await (const _ of runtime.run({
    ...input,
    messages: [
      ...input.messages,
      { id: "2", role: "user", content: "next", createdAt: "" },
    ],
  })) {
    /* consume */
  }
  const prompts = f.invocations.filter((i) => i.message.type === "user");
  expect(prompts[1]?.args).toContain("--resume=claude-session");
  expect(prompts[1]?.message.message.content).toBe("next");
  expect(prompts[0]?.args).toContain("max");
  expect(prompts[0]?.args).not.toContain("--dangerously-skip-permissions");
  expect(binding?.pending).toBeUndefined();
  expect(f.kills()).toBe(2);
});
it.each([true, false])(
  "handles Claude tool authorization: %s",
  async (allowed) => {
    const f = fixture(true);
    const runtime = new ClaudeRuntime(
      "fixture",
      {
        load: async () => undefined,
        save: async () => {},
        approve: async () => allowed,
      },
      { profileId: "p", model: "sonnet", reasoningEffort: "none" },
      f.spawn,
    );
    for await (const _ of runtime.run(input)) {
      /* consume */
    }
    expect(f.decisions[0].behavior).toBe(allowed ? "allow" : "deny");
    if (allowed) expect(f.decisions[0].updatedInput).toEqual({ path: "a.txt" });
  },
);
