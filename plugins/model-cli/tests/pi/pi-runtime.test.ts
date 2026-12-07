import { describe, expect, it } from "vitest";
import type {
  AgentEvent,
  ChatMessage,
  ModelAdapter,
  ModelRequest,
  ToolDefinition,
} from "@yomni/contracts";
import { nativeRuntime } from "./native-fixture";

const user = (content: string): ChatMessage => ({
  id: content,
  role: "user",
  content,
  createdAt: new Date().toISOString(),
});
const request = (signal = new AbortController().signal): ModelRequest => ({
  sessionId: "session" as ModelRequest["sessionId"],
  runId: "run" as ModelRequest["runId"],
  messages: [user("hello")],
  tools: [],
  signal,
});
const tool: ToolDefinition = {
  id: "record",
  title: "Record",
  description: "Record a value",
  inputSchema: {
    type: "object",
    properties: { value: { type: "string" } },
    required: ["value"],
  },
  requiredPermissions: [],
};

describe("Pi harness integration", () => {
  it("keeps model callbacks out of clone-transport prompt and context requests", async () => {
    const scopes: unknown[] = [];
    const cloneScope = ({
      signal: _signal,
      ...data
    }: {
      signal: AbortSignal;
    }) => {
      scopes.push(structuredClone(data));
    };
    const runtime = await nativeRuntime({
      collectPromptSections: async (scope) => {
        cloneScope(scope);
        return [];
      },
      transformPromptDocument: async (_blocks, scope) => {
        cloneScope(scope);
        return undefined;
      },
      collectContext: async (scope) => {
        cloneScope(scope);
        return [];
      },
      model: {
        async *stream() {
          yield { type: "completed" };
        },
      },
    });
    for await (const _event of runtime.run({
      ...request(),
      reportToolProgress: async () => {},
      recovery: {
        limit: 1,
        used: 0,
        tryConsume: () => true,
        resetAfterSuccess: () => {},
      },
    })) {
    }
    expect(scopes).toHaveLength(3);
    expect(scopes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sessionId: "session", runId: "run" }),
      ]),
    );
    for (const scope of scopes) {
      expect(scope).not.toHaveProperty("messages");
      expect(scope).not.toHaveProperty("reportToolProgress");
      expect(scope).not.toHaveProperty("recovery");
    }
  });

  it("runs Pi's tool loop through the authorized executor and saves intent before execution", async () => {
    let calls = 0;
    let executed = false;
    let committed = false;
    const model: ModelAdapter = {
      async *stream(input) {
        calls++;
        if (calls === 1) {
          yield { type: "text-delta", text: "Working" };
          yield {
            type: "tool-call",
            id: "call-1",
            name: "record",
            input: { value: "saved" },
          };
        } else {
          expect(
            input.messages.some(
              (item) =>
                item.role === "tool" &&
                item.toolCallId === "call-1" &&
                item.content === "saved",
            ),
          ).toBe(true);
          yield { type: "text-delta", text: "Done" };
        }
        yield {
          type: "completed",
          usage: { inputTokens: 10, outputTokens: 5 },
        };
      },
    };
    const events: AgentEvent[] = [];
    const runtime = await nativeRuntime({
      model,
      executor: {
        definitions: () => [tool],
        title: () => "Record",
        completedCall: () => undefined,
        async execute(_call, context) {
          expect(committed).toBe(true);
          expect(context.userMessage?.text).toBe("hello");
          executed = true;
          return "saved";
        },
      },
    });
    for await (const event of runtime.run(request())) {
      if (event.type === "tool-round-prepared") {
        expect(executed).toBe(false);
        committed = true;
      }
      events.push(event);
    }
    expect(calls).toBe(2);
    expect(executed).toBe(true);
    expect(
      events.filter((event) => event.type === "tool-finished"),
    ).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({
      type: "completed",
      usage: { inputTokens: 20, outputTokens: 10 },
    });
  });

  it("does not execute a tool from an incomplete model response", async () => {
    let executed = false;
    const runtime = await nativeRuntime({
      model: {
        async *stream() {
          yield {
            type: "tool-call",
            id: "partial",
            name: "record",
            input: { value: "partial" },
          };
        },
      },
      executor: {
        definitions: () => [tool],
        title: () => "Record",
        completedCall: () => undefined,
        execute: async () => {
          executed = true;
          return "unexpected";
        },
      },
    });
    await expect(
      (async () => {
        for await (const _event of runtime.run(request())) {
          /* consume */
        }
      })(),
    ).rejects.toThrow("interrupted");
    expect(executed).toBe(false);
  });

  it.each([false, true])(
    "executes routing tools, including transport-restored real names (%s)",
    async (restored) => {
      let calls = 0;
      let executed = false;
      const runtime = await nativeRuntime({
        model: {
          async *stream(input) {
            calls++;
            expect(input.tools.map((item) => item.id)).toEqual([
              "yomni_tool_call",
            ]);
            if (calls === 1)
              yield {
                type: "tool-call",
                id: "route",
                name: restored ? "record" : "yomni_tool_call",
                input: { value: "saved" },
              };
            else
              expect(input.messages.at(-1)).toMatchObject({
                role: "tool",
                content: "saved",
              });
            yield { type: "completed" };
          },
        },
        executor: {
          catalog: () => [tool],
          definitions: () => [
            {
              ...tool,
              id: "yomni_tool_call",
              inputSchema: restored
                ? {
                    type: "object",
                    properties: {
                      tool: { type: "string" },
                      input: { type: "object" },
                    },
                    required: ["tool", "input"],
                  }
                : tool.inputSchema,
            },
          ],
          title: () => "Call a tool",
          completedCall: () => undefined,
          async execute(call) {
            expect(call.name).toBe("yomni_tool_call");
            if (restored)
              expect(call.input).toEqual({
                tool: "record",
                input: { value: "saved" },
              });
            executed = true;
            return "saved";
          },
        },
      });
      for await (const event of runtime.run(request())) {
        if (restored && event.type === "tool-round-prepared")
          expect(event.assistant.toolCalls?.[0]?.name).toBe("record");
      }
      expect(calls).toBe(2);
      expect(executed).toBe(true);
    },
  );

  it("honors cancellation before a prepared tool can execute", async () => {
    const controller = new AbortController();
    let executed = false;
    const runtime = await nativeRuntime({
      model: {
        async *stream() {
          yield {
            type: "tool-call",
            id: "call",
            name: "record",
            input: { value: "x" },
          };
          yield { type: "completed" };
        },
      },
      executor: {
        definitions: () => [tool],
        title: () => "Record",
        completedCall: () => undefined,
        execute: async () => {
          executed = true;
          return "x";
        },
      },
    });
    await expect(
      (async () => {
        for await (const event of runtime.run(request(controller.signal))) {
          if (event.type === "tool-round-prepared") controller.abort();
        }
      })(),
    ).rejects.toBeDefined();
    expect(executed).toBe(false);
  });

  it("continues queued input and persists the earlier final reply", async () => {
    let calls = 0;
    let queued = false;
    const events: AgentEvent[] = [];
    const runtime = await nativeRuntime({
      model: {
        async *stream(input) {
          calls++;
          if (calls === 2)
            expect(
              input.messages.some((item) => item.content === "follow-up"),
            ).toBe(true);
          yield { type: "text-delta", text: calls === 1 ? "First" : "Second" };
          yield { type: "completed" };
        },
      },
      takeInput: async (finishing) =>
        finishing && !queued ? ((queued = true), [user("follow-up")]) : [],
    });
    for await (const event of runtime.run(request())) events.push(event);
    expect(calls).toBe(2);
    expect(events.find((event) => event.type === "messages")).toMatchObject({
      messages: [
        { role: "assistant", content: "First" },
        { role: "user", content: "follow-up" },
      ],
    });
  });

  it("enforces an explicit step budget instead of starting another request", async () => {
    const runtime = await nativeRuntime({
      model: {
        async *stream() {
          throw new Error("must not request");
        },
      },
      limits: { maxSteps: 0 },
    });
    await expect(
      (async () => {
        for await (const _event of runtime.run(request())) {
        }
      })(),
    ).rejects.toThrow("step limit");
  });
});
