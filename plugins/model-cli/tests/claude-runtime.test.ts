import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { expect, it, vi } from "vitest";
import type { ModelRequest } from "@yomni/contracts";
import { ClaudeRuntime } from "../src/protocols/claude-runtime";
import { ClaudeChannel } from "../src/protocols/claude-channel";
import { readClaudeToolReturnWithoutRequest } from "../src/protocols/claude-tool-return-without-request";
import type { ThreadBinding } from "../src/adapter";
import { harnessTurnInput } from "../src/protocols/session-input";
function fixture(
  permission: boolean | Record<string, unknown> = false,
  process = false,
  reply: readonly unknown[] = [
    {
      type: "stream_event",
      event: { delta: { type: "text_delta", text: "answer" } },
    },
    { type: "assistant", message: { content: [{ type: "text", text: "answer" }] } },
  ],
  stopScenario?: string,
) {
  const invocations: Array<{ args: readonly string[]; message: any }> = [];
  const decisions: any[] = [];
  let kills = 0;
  let sendFrame: (frame: unknown) => void = () => { throw new Error("not started"); };
  const spawn = (_: string, args: readonly string[]) => {
    const child = new EventEmitter() as ChildProcessWithoutNullStreams;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    const emit = (event: unknown) =>
      (child.stdout as PassThrough).write(JSON.stringify(event) + "\n");
    sendFrame = emit;
    let activeSession: string | undefined;
    const finish = () => {
      if (process) {
        emit({
          type: "stream_event",
          event: {
            type: "content_block_start",
            content_block: { type: "tool_use", id: "tool-1", name: "Read" },
          },
        });
        emit({
          type: "stream_event",
          event: {
            delta: { type: "thinking_delta", thinking: "Checking file" },
          },
        });
        emit({
          type: "assistant",
          message: {
            content: [
              { type: "thinking", thinking: "Checking file" },
              {
                type: "tool_use",
                id: "tool-1",
                name: "Read",
                input: { file_path: "a.txt" },
              },
            ],
          },
        });
        emit({
          type: "user",
          message: {
            content: [
              {
                type: "tool_result",
                tool_use_id: "tool-1",
                content: "file contents",
              },
            ],
          },
        });
      }
      for (const frame of reply) emit(frame);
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
          if (stopScenario && message.request?.subtype === "interrupt") {
            const result = {
              type: "result",
              subtype: "success",
              session_id: stopScenario === "foreign" ? "other" : activeSession,
              terminal_reason: stopScenario === "completed" ? "end_turn" : "aborted_tools",
            };
            if (stopScenario === "result-first") emit(result);
            emit({
              type: "control_response",
              response: {
                subtype: stopScenario === "refused" ? "error" : "success",
                request_id: message.request_id,
                response: { still_queued: stopScenario === "queued" ? ["other"] : [] },
              },
            });
            if (stopScenario !== "result-first" && stopScenario !== "missing")
              emit(result);
            continue;
          }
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
            if (stopScenario) {
              activeSession = message.session_id;
              emit({ type: "stream_event", event: { delta: { type: "text_delta", text: "partial" } } });
              continue;
            }
            if (permission)
              emit({
                type: "control_request",
                request_id: "approval",
                request: {
                  subtype: "can_use_tool",
                  tool_name: "Write",
                  input: { path: "a.txt" },
                  ...(typeof permission === "object" ? permission : {}),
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
  return { spawn, invocations, decisions, kills: () => kills, emit: (frame: unknown) => sendFrame(frame) };
}
const input = {
  sessionId: "chat",
  runId: "run",
  signal: new AbortController().signal,
  tools: [],
  messages: [{ id: "1", role: "user", content: "hello", createdAt: "" }],
} as unknown as ModelRequest;

it("keeps the Claude configuration across checkpoints and refuses to fork or resume elsewhere",async()=>{
  const f=fixture();
  const root=join(tmpdir(),"claude-first");
  const saved:ThreadBinding[]=[];
  const run=async(request:ModelRequest)=>{
    const runtime=new ClaudeRuntime("fixture",{load:async()=>saved.at(-1),
      save:async(_,b)=>{saved.push(b);},approve:async()=>false},
      {profileId:"cli",model:"m",reasoningEffort:"default"},f.spawn);
    for await (const _ of runtime.run(request)) { /* consume */ }
  };
  try {
    vi.stubEnv("CLAUDE_CONFIG_DIR",root);
    await run(input);
    const next={...input,runId:"second" as ModelRequest["runId"],messages:[...input.messages,
      {...input.messages[0]!,id:"2",content:"followup"}]};
    vi.stubEnv("CLAUDE_CONFIG_DIR",join(tmpdir(),"claude-second"));
    await expect(run(next)).rejects.toThrow(/original CLI configuration/);
    const prompts=()=>f.invocations.filter(({message})=>message.type==="user");
    expect(prompts()).toHaveLength(1);
    expect(saved).toHaveLength(2);
    expect(saved.every(b=>b.nativeRoot===root)).toBe(true);
    vi.stubEnv("CLAUDE_CONFIG_DIR",root);
    await run(next);
    expect(prompts()[1]?.args).toContain("--resume="+saved[1]!.threadId);
  } finally { vi.unstubAllEnvs(); }
});

it.each(["partial", "empty", "cancel", "unavailable", "multi"])(
  "routes Claude user questions outside approval decisions (%s)", async scenario => {
    const questions = ["Database?", "Features?", "Region?"].map((question, index) => ({
      question, header: question.slice(0, -1), multiSelect: index === 1,
      options: (index === 0 ? ["Postgres", "SQLite"] : index === 1 ? ["Auth", "Billing"] : ["US", "EU"])
        .map(label => ({ label })),
    }));
    const f = fixture({ tool_name: "AskUserQuestion", input: { questions }, tool_use_id: "t1" });
    const approve = vi.fn(async () => true);
    const ask = vi.fn(async () => scenario === "cancel" ? null : {
      kind: "answers" as const, answers: [
        { questionId: "q1", optionIds: scenario === "partial" ? ["o2"] : [] },
        { questionId: "q2", optionIds: scenario === "multi" ? ["o1", "o2"] : [] },
        { questionId: "q3", optionIds: [], ...(scenario === "partial" && { other: "Asia" }) },
      ],
    });
    const runtime = new ClaudeRuntime("fixture", {
      load: async () => undefined, save: async () => {}, approve,
      ...(scenario !== "unavailable" && { ask }),
    }, { profileId: "p", model: "sonnet", reasoningEffort: "none" }, f.spawn);
    for await (const _ of runtime.run({ ...input, workspaceGuard: "allow" })) { /* consume */ }
    expect(approve).not.toHaveBeenCalled();
    expect(ask).toHaveBeenCalledTimes(scenario === "unavailable" ? 0 : 1);
    if (scenario === "partial" || scenario === "multi") {
      const answers = scenario === "partial" ? { "Database?": "SQLite", "Region?": "Asia" } :
        { "Features?": ["Auth", "Billing"] };
      expect(f.decisions).toEqual([{ behavior: "allow", updatedInput: { questions, answers }, toolUseID: "t1" }]);
    } else expect(f.decisions).toEqual([expect.objectContaining({ behavior: "deny" })]);
  });

it.each(["quiet", "stream", "next", "wrong-tool", "no-recorder", "sibling", "compaction"])(
  "checks Claude post-tool silence against only the active native transcript (%s)", async scenario => {
    const root = await mkdtemp(join(tmpdir(), "yomni-claude-wait-"));
    const f = fixture(false, false, [], "wait");
    const diagnostic = vi.fn();
    const save = vi.fn();
    const runtime = new ClaudeRuntime("fixture", {
      load: async () => undefined, save, approve: async () => false, diagnostic,
      apiRoute: { home: root, baseUrl: "http://127.0.0.1", model: "fixture", apiKey: "private-marker" },
    }, { profileId: "p", model: "fixture", reasoningEffort: "none" }, f.spawn);
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const run = runtime.run({ ...input, workspacePath: root })[Symbol.asyncIterator]();
    try {
      await run.next();
      const id = f.invocations.find(row => row.message.type === "user")!.message.session_id;
      const dir = join(root, "projects", root.replace(/[^a-z0-9]/gi, "-"));
      await mkdir(dir, { recursive: true });
      const tool = { type: "tool_use", id: "private-tool", name: "Read" };
      const result = { type: "tool_result", tool_use_id: tool.id, content: "private-result" };
      const rows = [
        ...(scenario === "no-recorder" ? [] : [{ type: "api-request" }]),
        { type: "assistant", message: { id: "msg", stop_reason: "tool_use", content: [
          tool, ...(scenario === "sibling" ? [{ ...tool, id: "other" }] : []),
        ] } },
        { type: "user", timestamp: new Date().toISOString(), message: { content: [result] } },
        ...(scenario === "next" ? [{ type: "api-request" }] : []),
      ];
      await writeFile(join(dir, id + ".jsonl"), rows.map(row => JSON.stringify(row)).join("\n") + "\n");
      f.emit({ type: "user", session_id: id, message: { content: [
        { ...result, ...(scenario === "wrong-tool" ? { tool_use_id: "other" } : {}) },
      ] } });
      expect((await run.next()).value).toMatchObject({ type: "external-tool", status: "completed" });
      await vi.advanceTimersByTimeAsync(599_999);
      expect(diagnostic).not.toHaveBeenCalled();
      if (scenario === "stream") f.emit({ type: "stream_event", session_id: id, event: { type: "message_start" } });
      if (scenario === "compaction") f.emit({ type: "system", subtype: "status", status: "compacting", session_id: id });
      await vi.advanceTimersByTimeAsync(2_001);
      // Wait behind any in-flight probe before ending the run. Otherwise a
      // false positive might be hidden by the cancellation on completion.
      await readClaudeToolReturnWithoutRequest({ transcriptPath: "", quietMs: 0, stillWanted: () => false });
      if (scenario === "quiet") {
        await vi.waitFor(() => expect(diagnostic).toHaveBeenCalledOnce(), { interval: 10, timeout: 400 });
        expect(diagnostic.mock.calls[0]).toEqual([{
          operation: "cli.claude.tool-return-no-request", level: "warn", durationMs: expect.any(Number),
        }, input.sessionId]);
        expect(diagnostic.mock.calls[0]![0].durationMs).toBeGreaterThanOrEqual(600_000);
      }
      f.emit({ type: "result", session_id: id, subtype: "success" });
      expect((await run.next()).value).toMatchObject({ type: "completed" });
      expect((await run.next()).done).toBe(true);
      expect(save).toHaveBeenCalledTimes(2);
      expect(f.invocations.filter(row => row.message.type === "user")).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(600_000);
      expect(diagnostic).toHaveBeenCalledTimes(scenario === "quiet" ? 1 : 0);
    } finally {
      await run.return?.();
      vi.useRealTimers();
      await rm(root, { recursive: true, force: true });
    }
  },
);
it.each([
  { error: "authentication_failed", status: undefined, text: "You've hit your limit · resets 3pm",
    code: "MODEL_CONNECTION_AUTH", operation: "auth" },
  { error: "rate_limit", status: 429, text: "You've hit your weekly limit · resets 3pm (America/New_York)",
    code: "MODEL_CONNECTION_RATE_LIMIT", operation: "quota.weekly" },
  { error: "rate_limit", status: 429, text: "overloaded",
    code: "MODEL_CONNECTION_RATE_LIMIT", operation: "rate-limit" },
  { error: "rate_limit", status: 429, text: "All available accounts have exhausted a shared session or weekly usage limit.",
    code: "MODEL_CONNECTION_RATE_LIMIT", operation: "quota" },
  { error: "rate_limit", status: 401, text: "You've hit your weekly limit · resets 3pm",
    code: "MODEL_CONNECTION_AUTH", operation: "auth" },
])("reports Claude $operation through the model error contract without emitting its error as a reply", async test => {
  const diagnostic = vi.fn();
  const save = vi.fn();
  const f = fixture(false, false, [
    { type: "assistant", error: test.error, message: { content: [{ type: "text", text: test.text }] } },
    { type: "result", subtype: "success", is_error: true, api_error_status: test.status,
      terminal_reason: "api_error", result: test.text },
  ]);
  const runtime = new ClaudeRuntime("fixture", {
    load: async () => undefined, save, approve: async () => false, diagnostic,
  }, { profileId: "p", model: "fixture", reasoningEffort: "none" }, f.spawn);
  const events: unknown[] = [];
  await expect((async () => {
    for await (const event of runtime.run(input)) events.push(event);
  })()).rejects.toThrow(test.code);
  expect(events).toEqual([]);
  expect(diagnostic).toHaveBeenCalledOnce();
  const [event, scope] = diagnostic.mock.calls[0]!;
  expect(scope).toBe(input.sessionId);
  expect(event).toMatchObject({ operation: "cli.claude." + test.operation, level: "error", code: test.code });
  expect(JSON.stringify(event)).not.toContain(test.text);
  if (test.operation === "quota.weekly") expect(event.durationMs).toBeGreaterThan(0);
  expect(save).toHaveBeenCalledTimes(1);
  expect(save.mock.calls[0]?.[1]).toMatchObject({ pending: true });
  expect(f.invocations.filter(row => row.message.type === "user")).toHaveLength(1);
});

it("preserves the prior Claude session if stopped while saving an unsent replacement", async () => {
  const f = fixture();
  const controller = new AbortController();
  const prior = { threadId: "original", lastMessageId: "removed" };
  let stored: ThreadBinding | undefined = prior;
  const runtime = new ClaudeRuntime("claude", {
    load: async () => stored,
    save: async (_, next) => { stored = next; controller.abort(); },
    restoreUnsent: async (_, pending, previous) => {
      expect(pending).toEqual(stored);
      stored = previous;
    },
    approve: async () => false,
  }, { profileId: "profile", model: "sonnet", reasoningEffort: "none" }, f.spawn);
  const read = async () => {
    for await (const _ of runtime.run({
      ...input, signal: controller.signal,
      messages: [{ ...input.messages[0]!, previousLinkIds: ["removed"] }],
    })) { /* drain */ }
  };
  await expect(read()).rejects.toThrow();
  expect(controller.signal.aborted).toBe(true);
  expect(stored).toEqual(prior);
  expect(f.invocations.some(({ message }) => message.type === "user")).toBe(false);
});

it("accepts only root Claude title changes for the bound session", async () => {
  const event = { type: "system", subtype: "session_title_changed", session_id: "claude-session" };
  const f = fixture(false, false, [
    { ...event, title: "Nested", parent_tool_use_id: "child" },
    { ...event, title: "Other", session_id: "different" },
    { ...event, title: "Plan migration" },
  ]);
  const runtime = new ClaudeRuntime("claude", {
    load: async () => ({ threadId: "claude-session", lastMessageId: "prior" }),
    save: async () => {},
    approve: async () => false,
  }, { profileId: "profile", model: "sonnet", reasoningEffort: "none" }, f.spawn);
  const events = [];
  for await (const item of runtime.run({
    ...input, messages: [{ ...input.messages[0]!, id: "prior" }, ...input.messages],
  })) events.push(item);
  expect(events.filter(item => item.type === "session-title")).toEqual([
    { type: "session-title", title: "Plan migration" },
  ]);
});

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
it("reconciles a matching streamed prefix with the complete Claude assistant snapshot", async () => {
  const f = fixture(false, false, [
    {
      type: "stream_event",
      event: { delta: { type: "thinking_delta", thinking: "Verifying" } },
    },
    {
      type: "stream_event",
      event: { delta: { type: "text_delta", text: "First " } },
    },
    {
      type: "assistant",
      message: {
        content: [
          { type: "thinking", thinking: "Verifying path." },
          { type: "text", text: "First " },
          { type: "text", text: "line.\nSecond line." },
        ],
      },
    },
    {
      type: "assistant",
      message: { content: [{ type: "text", text: "\nA separate message." }] },
    },
  ]);
  const runtime = new ClaudeRuntime("claude", {
    load: async () => undefined,
    save: async () => {},
    approve: async () => false,
  }, { profileId: "profile", model: "sonnet", reasoningEffort: "none" }, f.spawn);
  const events = [];
  for await (const event of runtime.run(input)) events.push(event);
  expect(
    events.filter((event) => event.type === "text-delta").map((event) => event.text),
  ).toEqual(["First ", "line.\nSecond line.", "\nA separate message."]);
  expect(
    events.filter((event) => event.type === "thinking-delta").map((event) => event.text),
  ).toEqual(["Verifying", " path."]);
  expect(events.at(-1)).toEqual({ type: "completed" });
});

it("keeps streamed Claude text when a snapshot cannot be reconciled by appending", async () => {
  const f = fixture(false, false, [
    {
      type: "stream_event",
      event: { delta: { type: "text_delta", text: "Original" } },
    },
    { type: "assistant", message: { content: [{ type: "text", text: "Different text" }] } },
  ]);
  const runtime = new ClaudeRuntime("claude", {
    load: async () => undefined,
    save: async () => {},
    approve: async () => false,
  }, { profileId: "profile", model: "sonnet", reasoningEffort: "none" }, f.spawn);
  const events = [];
  for await (const event of runtime.run(input)) events.push(event);
  expect(events).toEqual([
    { type: "text-delta", text: "Original" },
    { type: "completed" },
  ]);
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
it.each([
  { route: "new with short history", resume: false, long: false },
  { route: "resumed with long history", resume: true, long: true },
])(
  "hands off history from Codex to a $route Claude thread",
  async ({ resume, long }) => {
    const f = fixture();
    const anchor = {
      ...input.messages[0]!,
      content: "Already known by Claude",
    };
    const current = "Continue in Claude.\nUse the current file.";
    const attachment = {
      id: "current-file",
      name: "current.txt",
      mimeType: "text/plain",
      size: 20,
    };
    const file = vi.fn(async () => ({
      ...attachment,
      path: "D:/session/current.txt",
    }));
    const toolResult =
      "Codex build log" +
      (long ? "\n多语言构建日志".repeat(40_000) : ": success");
    const runtime = new ClaudeRuntime(
      "fixture",
      {
        historyInputBudget: 32_768,
        load: async () =>
          resume
            ? {
                threadId: "claude-session",
                ...harnessTurnInput({ ...input, messages: [anchor] })
                  .checkpoint,
              }
            : undefined,
        save: async () => {},
        approve: async () => false,
        file,
      },
      { profileId: "p", model: "sonnet", reasoningEffort: "none" },
      f.spawn,
    );
    for await (const _ of runtime.run({
      ...input,
      messages: [
        anchor,
        { ...anchor, id: "foreign-task", content: "Task requested in Codex" },
        {
          id: "foreign-tool",
          role: "tool",
          content: toolResult,
          createdAt: "",
        },
        {
          id: "foreign-reply",
          role: "assistant",
          content: "Codex reported the next step",
          createdAt: "",
        },
        {
          ...anchor,
          id: "current",
          content: current,
          attachments: [attachment],
        },
      ],
    })) {
      /* consume */
    }

    const prompt = f.invocations.find(({ message }) => message.type === "user");
    expect(prompt?.args.some((arg) => arg.startsWith("--session-id="))).toBe(
      !resume,
    );
    expect(prompt?.args.includes("--resume=claude-session")).toBe(resume);
    const text: string = prompt?.message.message.content;
    expect(text).toContain("Task requested in Codex");
    expect(text).toContain("Codex reported the next step");
    expect(text.includes(anchor.content)).toBe(!resume);
    expect(text.includes("Codex build log")).toBe(!long);
    expect(text).toContain(current);
    expect(text).toContain('"current.txt": D:/session/current.txt');
    expect(file).toHaveBeenCalledWith(attachment.id);
  },
);

it.each([false, true])("edits a Claude turn without replay or uncertain resume (stop: %s)", async (stop) => {
  const f = fixture();
  let binding: ThreadBinding | undefined;
  const runtime = new ClaudeRuntime("fixture", {
    load: async () => binding,
    save: async (_, next) => { binding = next; },
    approve: async () => false,
  }, { profileId: "p", model: "sonnet", reasoningEffort: "none" }, f.spawn);
  const controller = new AbortController();
  const initial = async () => {
    for await (const event of runtime.run({ ...input, signal: controller.signal })) {
      if (stop && event.type === "text-delta") controller.abort();
    }
  };
  if (stop) await expect(initial()).rejects.toThrow();
  else await initial();
  const send = async () => {
    const events = [];
    for await (const event of runtime.run({
      ...input,
      messages: [{ ...input.messages[0]!, id: "replacement", previousLinkIds: ["1"], content: "edited" }],
    })) events.push(event);
    return events.at(-1)?.type;
  };
  if (stop) await expect(send()).rejects.toThrow("unconfirmed");
  else expect(await send()).toBe("completed");
  const submitted = f.invocations.filter(({ message }) => message.type === "user");
  expect(submitted.map(({ message }) => message.message.content)).toEqual(
    stop ? ["hello"] : ["hello", "edited"],
  );
  expect(submitted.some(({ args }) => args.some((arg) => arg.startsWith("--resume=")))).toBe(false);
});

it.each(["cancelled", "result-first", "refused", "queued", "completed", "foreign", "missing"])(
  "settles a Claude stop only with both matching receipts (%s)", async (scenario) => {
    const f = fixture(false, false, [], scenario);
    const saves: ThreadBinding[] = [];
    const runtime = new ClaudeRuntime("fixture", {
      load: async () => saves.at(-1),
      save: async (_, next) => { saves.push(next); },
      approve: async () => false,
    }, { profileId: "p", model: "sonnet", reasoningEffort: "none" }, f.spawn);
    const controller = new AbortController();
    const run = async () => {
      for await (const event of runtime.run({ ...input, signal: controller.signal })) {
        if (event.type === "text-delta") controller.abort();
      }
    };
    await expect(run()).rejects.toThrow();
    expect(f.invocations.filter(({ message }) => message.request?.subtype === "interrupt")).toHaveLength(1);
    const confirmed = scenario === "cancelled" || scenario === "result-first";
    expect(saves.map((saved) => !!saved.pending)).toEqual(confirmed ? [true, false] : [true]);
    expect(saves.at(-1)?.threadId).toBe(saves[0]?.threadId);
    expect(f.kills()).toBe(1);
  },
);

it("does not replace a resumed Claude session with an unrelated result", async () => {
  const f = fixture();
  const saves: ThreadBinding[] = [];
  const runtime = new ClaudeRuntime("fixture", {
    load: async () => ({ threadId: "expected", lastMessageId: "prior" }),
    save: async (_, next) => { saves.push(next); },
    approve: async () => false,
  }, { profileId: "p", model: "sonnet", reasoningEffort: "none" }, f.spawn);
  const read = async () => {
    for await (const _event of runtime.run({
      ...input, messages: [{ ...input.messages[0]!, id: "prior" }, ...input.messages],
    })) { /* Drain to the provider result. */ }
  };
  await expect(read()).rejects.toThrow(/different/);
  expect(saves).toEqual([expect.objectContaining({ threadId: "expected", pending: true })]);
});
it("preserves an unconfirmed Claude binding before sending a budgeted handoff", async () => {
  const f = fixture();
  const save = vi.fn(async () => {});
  const runtime = new ClaudeRuntime(
    "fixture",
    {
      historyInputBudget: 32_768,
      load: async () => ({
        threadId: "claude-session",
        ...harnessTurnInput(input).checkpoint,
        pending: true,
      }),
      save,
      approve: async () => false,
    },
    { profileId: "p", model: "sonnet", reasoningEffort: "none" },
    f.spawn,
  );
  await expect(
    runtime
      .run({
        ...input,
        messages: [
          ...input.messages,
          { ...input.messages[0]!, id: "next", content: "Continue" },
        ],
      })
      [Symbol.asyncIterator]()
      .next(),
  ).rejects.toThrow(/unconfirmed/);
  expect(f.invocations).toEqual([]);
  expect(save).not.toHaveBeenCalled();
});

it("projects Claude thinking and live tool execution without duplicate thinking", async () => {
  const f = fixture(false, true);
  const runtime = new ClaudeRuntime(
    "claude",
    {
      load: async () => undefined,
      save: async () => {},
      approve: async () => false,
    },
    { profileId: "profile", model: "sonnet", reasoningEffort: "none" },
    f.spawn,
  );
  const events = [];
  for await (const event of runtime.run(input)) events.push(event);
  expect(events.filter((event) => event.type === "thinking-delta")).toEqual([
    { type: "thinking-delta", text: "Checking file" },
  ]);
  expect(events.filter((event) => event.type === "external-tool")).toEqual([
    { type: "external-tool", id: "tool-1", name: "Read", executionOrigin: "claude-native", status: "running" },
    {
      type: "external-tool",
      id: "tool-1",
      name: "Read",
      executionOrigin: "claude-native",
      input: { file_path: "a.txt" },
      status: "running",
    },
    {
      type: "external-tool",
      id: "tool-1",
      name: "tool",
      status: "completed",
      output: "file contents",
    },
  ]);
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
it("uses the confirmed canvas allow mode for a Claude tool request", async () => {
  const f = fixture(true);
  const runtime = new ClaudeRuntime(
    "fixture",
    {
      load: async () => undefined,
      save: async () => {},
      approve: async () => false,
    },
    { profileId: "p", model: "sonnet", reasoningEffort: "none" },
    f.spawn,
  );
  for await (const _ of runtime.run({ ...input, workspaceGuard: "allow" })) {
    /* consume */
  }
  expect(f.decisions[0].behavior).toBe("allow");
});

it("reports the latest Claude context separately from cumulative usage", async () => {
  const f = fixture(false, false, [
    { type: "assistant", message: {
      model: "claude-test",
      content: [{ type: "text", text: "Done" }],
      usage: { input_tokens: 25, cache_read_input_tokens: 50, output_tokens: 5 },
    } },
    { type: "result", subtype: "success", session_id: "claude-session",
      modelUsage: { "claude-test": { contextWindow: 200000 } },
      usage: { input_tokens: 125, cache_read_input_tokens: 50, output_tokens: 30 },
    },
  ]);
  const runtime = new ClaudeRuntime("claude", {
    load: async () => undefined, save: async () => {}, approve: async () => false,
  }, { profileId: "profile", model: "sonnet", reasoningEffort: "none" }, f.spawn);
  const events = [];
  for await (const event of runtime.run(input)) events.push(event);
  expect(events.slice(-2)).toMatchObject([
    { type: "context-usage", inputBudget: 200000, usage: { inputTokens: 75, outputTokens: 5 } },
    { type: "completed", usage: { inputTokens: 175, outputTokens: 30 } },
  ]);
});

it.each([
  ["repair", "lead", [{ type: "assistant", message: { model: "<synthetic>", usage: { input_tokens: 2 } } }], { lead: 100 }, 100],
  ["missing metadata", "lead", [{ type: "assistant", message: { content: [] } }], { lead: 100 }, 100],
  ["window suffix on result", "lead", [], { "lead[1m]": 100 }, 100],
  ["window suffix on reply", "lead[1m]", [], { lead: 100 }, 100],
  ["exact model", "lead", [], { lead: 100, "lead[1m]": 200 }, 100],
  ["ambiguous variants", "lead", [], { "lead[1m]": 200, "lead[2m]": 300 }, undefined],
  ["new model without usage", "lead", [{ type: "assistant", message: { model: "new" } }], { lead: 100, new: 200 }, undefined],
] as const)("pairs Claude context with the same request for %s", async (_, model, frames, budgets, expected) => {
  const f = fixture(false, false, [
    { type: "assistant", message: { model, usage: { input_tokens: 25, output_tokens: 5 } } },
    ...frames,
    { type: "result", subtype: "success", session_id: "claude-session",
      modelUsage: Object.fromEntries(Object.entries(budgets).map(([id, contextWindow]) => [id, { contextWindow }])),
    },
  ]);
  const runtime = new ClaudeRuntime("claude", {
    load: async () => undefined, save: async () => {}, approve: async () => false,
  }, { profileId: "profile", model: "sonnet", reasoningEffort: "none" }, f.spawn);
  const events = [];
  for await (const event of runtime.run(input)) events.push(event);
  expect(events.filter(event => event.type === "context-usage")).toEqual(
    expected ? [expect.objectContaining({ inputTokens: 25, inputBudget: expected })] : [],
  );
  expect(events.at(-1)?.type).toBe("completed");
});

it("does not transfer a budget between different explicit window sizes", async () => {
  const f = fixture(false, false, [
    { type: "assistant", message: { model: "lead[1m]", usage: { input_tokens: 3, output_tokens: 1 } } },
    { type: "result", subtype: "success", session_id: "claude-session",
      modelUsage: { "lead[2m]": { contextWindow: 2000000 } } },
  ]);
  const runtime = new ClaudeRuntime("claude", {
    load: async () => undefined, save: async () => {}, approve: async () => false,
  }, { profileId: "profile", model: "sonnet", reasoningEffort: "none" }, f.spawn);
  const events = [];
  for await (const event of runtime.run(input)) events.push(event.type);
  expect(events).not.toContain("context-usage");
  expect(events.at(-1)).toBe("completed");
});
