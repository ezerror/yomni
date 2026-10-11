import { describe, expect, it } from "vitest";
import type { ModelRequest, AgentEvent } from "@modera/contracts";
import {
  CodexRuntime,
  type ThreadBinding,
} from "../apps/desktop/src/main/connections/protocols/codex-runtime";
import type {
  AgentRpc,
  RpcMessage,
} from "../apps/desktop/src/main/connections/transport/stdio-rpc";

class FixtureRpc implements AgentRpc {
  listeners = new Set<(event: RpcMessage) => void>();
  calls: Array<{ method: string; params: any }> = [];
  replies: unknown[] = [];
  closed = false;
  mode: "complete" | "approval" | "disconnect" | "wait" | "process" | "error" =
    "complete";
  writerConflicts = 0;
  emit(event: RpcMessage) {
    for (const listener of this.listeners) listener(event);
  }
  async request<T = any>(method: string, params: any): Promise<T> {
    this.calls.push({ method, params });
    if (
      (method === "thread/resume" || method === "turn/start") &&
      this.writerConflicts-- > 0
    )
      throw new Error("thread thread-1 already has an active writer");
    if (method.startsWith("thread/"))
      return { thread: { id: "thread-1" } } as T;
    if (method === "turn/start") {
      if (this.mode === "error")
        this.emit({
          method: "error",
          params: {
            threadId: "thread-1",
            turnId: "turn-1",
            willRetry: false,
            error: { message: "network connection failed" },
          },
        });
      if (this.mode === "disconnect")
        this.emit({
          method: "connection/closed",
          params: { message: "lost connection" },
        });
      if (this.mode === "approval")
        this.emit({
          id: 7,
          method: "item/commandExecution/requestApproval",
          params: { threadId: "thread-1", command: "test" },
        });
      if (this.mode === "complete") this.complete();
      if (this.mode === "process") {
        this.emit({
          method: "item/reasoning/summaryTextDelta",
          params: { threadId: "thread-1", delta: "Thinking" },
        });
        this.emit({
          method: "item/started",
          params: {
            threadId: "thread-1",
            item: {
              id: "cmd-1",
              type: "commandExecution",
              command: "pwd",
              status: "inProgress",
            },
          },
        });
        this.emit({
          method: "item/completed",
          params: {
            threadId: "thread-1",
            item: {
              id: "cmd-1",
              type: "commandExecution",
              command: "pwd",
              status: "completed",
              aggregatedOutput: "D:/modera",
            },
          },
        });
        this.complete();
      }
      return { turn: { id: "turn-1" } } as T;
    }
    return {} as T;
  }
  complete() {
    this.emit({
      method: "item/agentMessage/delta",
      params: { threadId: "thread-1", delta: "answer" },
    });
    this.emit({
      method: "turn/completed",
      params: {
        threadId: "thread-1",
        turn: { id: "turn-1", status: "completed" },
      },
    });
  }
  notify() {}
  reply(id: string | number, result: unknown) {
    this.replies.push({ id, result });
    this.complete();
  }
  reject() {}
  subscribe(listener: (event: RpcMessage) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  close() {
    this.closed = true;
  }
}
const selection = {
  profileId: "connection",
  model: "example-model",
  reasoningEffort: "medium" as const,
};
const request = {
  sessionId: "session",
  runId: "run",
  signal: new AbortController().signal,
  tools: [],
  messages: [
    { id: "user-1", role: "user", content: "hello", createdAt: "now" },
  ],
} as unknown as ModelRequest;
async function collect(runtime: CodexRuntime, input = request) {
  const events: AgentEvent[] = [];
  for await (const event of runtime.run(input)) events.push(event);
  return events;
}
describe("Codex external runtime", () => {
  it("surfaces terminal CLI errors immediately instead of waiting for the image timeout", async () => {
    const rpc = new FixtureRpc();
    rpc.mode = "error";
    const phases: string[] = [];
    const runtime = new CodexRuntime(
      {
        connect: async () => rpc,
        load: async () => undefined,
        save: async () => {},
        approve: async () => false,
        imageTask: {
          references: [],
          progress: async (phase) => {
            phases.push(phase);
          },
        },
      },
      selection,
    );
    await expect(collect(runtime)).rejects.toThrow(
      "CODEX_REQUEST_FAILED: network connection failed",
    );
    expect(phases).toEqual([
      "connecting",
      "thread-created",
      "turn-started",
      "cli-error",
    ]);
    expect(rpc.closed).toBe(true);
  });
  it("starts full-access turns without a Codex sandbox or approval prompts", async () => {
    const rpc = new FixtureRpc();
    await collect(
      new CodexRuntime(
        {
          connect: async () => rpc,
          load: async () => undefined,
          save: async () => {},
          approve: async () => false,
          approvalMode: () => "full",
        },
        selection,
      ),
    );
    expect(rpc.calls[0]?.params).toMatchObject({
      approvalPolicy: "never",
      sandbox: "danger-full-access",
    });
  });
  it("uses a read-only sandbox for plan turns even when global access is full", async () => {
    const rpc = new FixtureRpc();
    await collect(
      new CodexRuntime(
        {
          connect: async () => rpc,
          load: async () => undefined,
          save: async () => {},
          approve: async () => false,
          approvalMode: () => "full",
        },
        selection,
        "plan",
      ),
    );
    expect(rpc.calls[0]?.params).toMatchObject({
      approvalPolicy: "never",
      sandbox: "read-only",
    });
    expect(
      rpc.calls.find((call) => call.method === "turn/start")?.params.input[0]
        .text,
    ).toMatch(/Do not (?:make changes|change files)/);
  });
  it("streams without nesting another agent loop, persists a resume binding and sends only new user input", async () => {
    const rpc = new FixtureRpc();
    let binding: ThreadBinding | undefined;
    const runtime = new CodexRuntime(
      {
        connect: async () => rpc,
        load: async () => binding,
        save: async (_, next) => {
          binding = next;
        },
        approve: async () => false,
      },
      selection,
    );
    expect((await collect(runtime)).map((e) => e.type)).toEqual([
      "text-delta",
      "completed",
    ]);
    expect(binding).toEqual({
      threadId: "thread-1",
      lastMessageId: "user-1",
      lastTurnId: "turn-1",
    });
    expect(rpc.closed).toBe(true);
    const second = new FixtureRpc();
    const resumed = new CodexRuntime(
      {
        connect: async () => second,
        load: async () => binding,
        save: async (_, next) => {
          binding = next;
        },
        approve: async () => false,
      },
      selection,
    );
    await collect(resumed, {
      ...request,
      messages: [
        ...request.messages,
        { ...request.messages[0]!, id: "user-2", content: "next" },
      ],
    });
    expect(second.calls[0]?.method).toBe("thread/resume");
    expect(
      second.calls.find((c) => c.method === "turn/start")?.params.input[0].text,
    ).toBe("next");
  });
  it("routes approval through the host and propagates refusal", async () => {
    const rpc = new FixtureRpc();
    rpc.mode = "approval";
    await collect(
      new CodexRuntime(
        {
          connect: async () => rpc,
          load: async () => undefined,
          save: async () => {},
          approve: async () => false,
        },
        selection,
      ),
    );
    expect(rpc.replies).toEqual([{ id: 7, result: { decision: "decline" } }]);
  });
  it("projects Codex reasoning and tool lifecycle into the conversation stream", async () => {
    const rpc = new FixtureRpc();
    rpc.mode = "process";
    const events = await collect(
      new CodexRuntime(
        {
          connect: async () => rpc,
          load: async () => undefined,
          save: async () => {},
          approve: async () => false,
        },
        selection,
      ),
    );
    expect(events).toEqual([
      { type: "thinking-delta", text: "Thinking" },
      {
        type: "external-tool",
        id: "cmd-1",
        name: "commandExecution",
        input: { command: "pwd" },
        status: "running",
        output: "",
      },
      {
        type: "external-tool",
        id: "cmd-1",
        name: "commandExecution",
        input: { command: "pwd" },
        status: "completed",
        output: "D:/modera",
      },
      { type: "text-delta", text: "answer" },
      { type: "completed" },
    ]);
  });
  it("retries a transient Codex writer conflict when resuming the next turn", async () => {
    const rpc = new FixtureRpc();
    rpc.writerConflicts = 2;
    await collect(
      new CodexRuntime(
        {
          connect: async () => rpc,
          load: async () => ({ threadId: "thread-1", lastMessageId: "user-0" }),
          save: async () => {},
          approve: async () => false,
        },
        selection,
      ),
      {
        ...request,
        messages: [
          { ...request.messages[0]!, id: "user-0" },
          request.messages[0]!,
        ],
      },
    );
    expect(
      rpc.calls.filter((call) => call.method === "thread/resume"),
    ).toHaveLength(3);
    expect(
      rpc.calls.filter((call) => call.method === "turn/start"),
    ).toHaveLength(1);
  });
  it("rejects a disconnected stream and closes resources", async () => {
    const rpc = new FixtureRpc();
    rpc.mode = "disconnect";
    await expect(
      collect(
        new CodexRuntime(
          {
            connect: async () => rpc,
            load: async () => undefined,
            save: async () => {},
            approve: async () => false,
          },
          selection,
        ),
      ),
    ).rejects.toThrow("lost connection");
    expect(rpc.closed).toBe(true);
  });
  it("interrupts a running turn on cancellation", async () => {
    const rpc = new FixtureRpc();
    rpc.mode = "wait";
    const controller = new AbortController();
    const running = collect(
      new CodexRuntime(
        {
          connect: async () => rpc,
          load: async () => undefined,
          save: async () => {},
          approve: async () => false,
        },
        selection,
      ),
      { ...request, signal: controller.signal },
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    await expect(running).rejects.toThrow();
    expect(rpc.calls.some((call) => call.method === "turn/interrupt")).toBe(
      true,
    );
    expect(rpc.closed).toBe(true);
  });
});
