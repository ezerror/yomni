import { it, expect } from "vitest";
import type {
  AgentEvent,
  DiagnosticEvent,
  ModelRequest,
} from "@yomni/contracts";
import type { ThreadBinding } from "../src/adapter";
import { AcpRuntime } from "../src/protocols/acp-runtime";
import { grokExtensions } from "../src/protocols/grok-acp";
import { AcpAgentError } from "../src/transport/acp/acp-errors";
import type { AgentRpc, RpcMessage } from "../src/transport/stdio-rpc";

type Frame = Record<string, any>;
const sessionId = "remote";
const denied = {
  cancellationCategory: "HookDenied",
  cancellationContext: { reason: "private instruction" },
};
const models = {
  currentModelId: "b",
  availableModels: [
    { modelId: "a", _meta: { totalContextTokens: 400 } },
    { modelId: "b", _meta: { totalContextTokens: 1000 } },
  ],
};
async function turn(
  script: (prompt: string, emit: (m: RpcMessage) => void) => Frame,
  grok = true,
) {
  let emit!: (m: RpcMessage) => void;
  let finish!: (value: unknown) => void;
  const events: AgentEvent[] = [];
  const diagnostics: DiagnosticEvent[] = [];
  const saved: ThreadBinding[] = [];
  const replies: unknown[] = [];
  const rpc: AgentRpc = {
    subscribe(fn) {
      emit = fn;
      return () => {};
    },
    async request<T>(method: string, params: any): Promise<T> {
      if (method === "initialize")
        return { protocolVersion: 1, _meta: { modelState: models } } as T;
      if (method === "session/new") return { sessionId } as T;
      if (method !== "session/prompt") throw new Error(method);
      const result = script(params._meta?.promptId, emit);
      if (result.wait)
        return new Promise<T>((resolve) => {
          finish = (value) => resolve(value as T);
        });
      return result as T;
    },
    reply(id, result) {
      replies.push({ id, result });
      finish({ stopReason: "end_turn" });
    },
    reject(id) {
      replies.push({ id, rejected: true });
      finish({ stopReason: "end_turn" });
    },
    close() {},
    notify() {},
  };
  const runner = new AcpRuntime(
    () => rpc,
    {
      load: async () => undefined,
      save: async (_, b) => {
        saved.push(b);
      },
      diagnostic: (d) => {
        diagnostics.push(d);
      },
      approve: async () => {
        throw new Error("unexpected approval");
      },
    },
    { model: "b", profileId: "profile", reasoningEffort: "none" },
    grok ? { extensions: grokExtensions } : {},
  );
  let error;
  try {
    for await (const event of runner.run({
      sessionId: "local" as ModelRequest["sessionId"],
      runId: "run" as ModelRequest["runId"],
      tools: [],
      messages: [{ id: "m", role: "user", content: "test", createdAt: "" }],
      signal: AbortSignal.timeout(2000),
    }))
      events.push(event);
  } catch (e) {
    error = String(e);
  }
  return { events, diagnostics, error, binding: saved.at(-1), replies };
}
it.each(["notification", "receipt", "both", "completion"])(
  "distinguishes Grok hook denial from manual cancellation (%s)",
  async (mode) => {
    const r = await turn((promptId, send) => {
      if (mode === "notification" || mode === "both")
        send({
          method: "_x.ai/session_notification",
          params: {
            sessionId,
            update: {
              sessionUpdate: "turn_completed",
              prompt_id: promptId,
              stop_reason: "cancelled",
            },
            _meta: denied,
          },
        });
      if (mode === "completion" || mode === "both")
        send({
          method: "x.ai/session/prompt_complete",
          params: { sessionId, promptId, stopReason: "cancelled", ...denied },
        });
      return {
        stopReason: "cancelled",
        _meta: {
          sessionId,
          promptId,
          ...(mode === "receipt" || mode === "both" ? denied : {}),
        },
      };
    });
    expect(r.error).toContain("MODEL_RESPONSE_REFUSED");
    expect(r.diagnostics).toEqual([
      {
        level: "error",
        operation: "cli.grok.hook-denied",
        code: "MODEL_RESPONSE_REFUSED",
      },
    ]);
    expect(r.binding?.pending).toBeFalsy();
    expect(JSON.stringify(r)).not.toContain("private instruction");
  },
);
it.each(["error", "rate_limit", "rpc", "lost"])(
  "reports Grok failures without trusting a notification as a receipt (%s)",
  async (mode) => {
    const r = await turn((promptId, send) => {
      if (mode === "rpc")
        throw new AcpAgentError(-32003, "private instruction");
      send({
        method: "_x.ai/session/prompt_complete",
        params: {
          sessionId,
          promptId,
          stopReason: mode === "lost" ? "error" : mode,
          agentResult: "private instruction",
        },
      });
      if (mode === "lost") throw new Error("connection gone");
      return { stopReason: mode };
    });
    const limited = mode === "rate_limit" || mode === "rpc";
    expect(r.error).toContain(
      limited ? "MODEL_CONNECTION_RATE_LIMIT" : "MODEL_CONNECTION_UNAVAILABLE",
    );
    expect(r.diagnostics).toHaveLength(1);
    expect(r.binding?.pending).toBe(true);
    expect(JSON.stringify(r)).not.toContain("private instruction");
  },
);
it("ignores foreign prompts and explicit replay markers without reclassifying manual stop", async () => {
  const r = await turn((promptId, send) => {
    for (const params of [
      { sessionId, promptId: "other" },
      { sessionId: "other", promptId },
      { sessionId, promptId, _meta: { isReplay: true } },
    ])
      send({
        method: "_x.ai/session/prompt_complete",
        params: { ...params, stopReason: "cancelled", ...denied },
      });
    send({
      method: "x.ai/session/update",
      params: {
        sessionId,
        update: {
          sessionUpdate: "turn_completed",
          prompt_id: "old",
          stop_reason: "cancelled",
        },
        _meta: denied,
      },
    });
    return { stopReason: "cancelled" };
  });
  expect(r.error).toContain("cancelled");
  expect(r.diagnostics).toEqual([]);
});
it.each(["_x.ai/exit_plan_mode", "x.ai/exit_plan_mode"])(
  "presents %s without starting execution",
  async (method) => {
    const r = await turn((_, send) => {
      send({
        id: 0,
        method,
        params: {
          sessionId,
          toolCallId: "plan",
          planContent: "  1. Read\n2. Review  ",
        },
      });
      return { wait: true };
    });
    expect(r.replies).toMatchObject([
      {
        id: 0,
        result: {
          outcome: "abandoned",
          feedback: expect.stringContaining("wait"),
        },
      },
    ]);
    expect(r.events).toEqual([
      { type: "text-delta", text: "1. Read\n2. Review" },
      { type: "completed" },
    ]);
  },
);
it.each(["initialize", "models/update"])(
  "uses the latest response and active model window from %s",
  async (mode) => {
    const r = await turn((promptId, send) => {
      if (mode === "models/update")
        send({
          method: "_x.ai/models/update",
          params: { ...models, currentModelId: "a" },
        });
      for (const n of [10, 20, -1])
        send({
          method: "x.ai/session/update",
          params: {
            sessionId,
            _meta: { promptId },
            update: {
              sessionUpdate: "response_completed",
              usage: {
                input_tokens: n,
                cache_read_input_tokens: 3,
                cache_creation_input_tokens: 4,
                output_tokens: 5,
              },
            },
          },
        });
      return { stopReason: "end_turn" };
    });
    expect(r.events).toEqual([
      {
        type: "context-usage",
        phase: "end",
        inputBudget: mode === "initialize" ? 1000 : 400,
        inputTokens: 27,
        usage: {
          inputTokens: 27,
          cacheReadTokens: 3,
          cacheWriteTokens: 4,
          outputTokens: 5,
        },
      },
      { type: "completed" },
    ]);
  },
);
it("uses the latest live ACP occupancy without fabricating billable tokens", async () => {
  const r = await turn((_, send) => {
    for (const [used, size] of [
      [1, 20],
      [12, 100],
      [-1, 4],
      [8, 0],
      [1.5, 80],
    ])
      send({
        method: "session/update",
        params: {
          sessionId,
          update: { sessionUpdate: "usage_update", used, size },
        },
      });
    return { stopReason: "end_turn" };
  }, false);
  expect(r.events).toEqual([
    { type: "context-usage", phase: "end", inputBudget: 100, inputTokens: 12 },
    { type: "completed" },
  ]);
});
