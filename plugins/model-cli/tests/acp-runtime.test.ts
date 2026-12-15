import { describe, expect, it } from "vitest";
import type { AgentEvent, ModelRequest } from "@yomni/contracts";
import { AcpRuntime } from "../src/protocols/acp-runtime";
import type { RuntimePorts, ThreadBinding } from "../src/adapter";
import type { AgentRpc, RpcMessage } from "../src/transport/stdio-rpc";

class AcpFixture implements AgentRpc {
  listeners = new Set<(message: RpcMessage) => void>();
  calls: Array<{ method: string; params: any }> = [];
  replies: any[] = [];
  closed = false;
  resume = true;
  permission = false;
  form?: Record<string, unknown>;
  wait = false;
  finish: ((result: any) => void) | undefined;
  emit(message: RpcMessage) {
    this.listeners.forEach((listener) => listener(message));
  }
  async request<T = any>(method: string, params: any): Promise<T> {
    this.calls.push({ method, params });
    if (method === "initialize")
      return {
        protocolVersion: 1,
        agentCapabilities: { loadSession: this.resume },
      } as T;
    if (method === "session/new") return { sessionId: "remote-session" } as T;
    if (method === "session/load") this.chunk("old replay");
    if (method === "session/prompt") {
      if (this.permission || this.wait || this.form)
        return new Promise((resolve) => {
          this.finish = resolve;
          if (this.form) this.emit({ id: 8, method: "elicitation/create", params: this.form });
          if (this.permission)
            this.emit({
              id: 9,
              method: "session/request_permission",
              params: {
                sessionId: "remote-session",
                toolCall: { title: "write a file" },
                options: [
                  { optionId: "yes", kind: "allow_once" },
                  { optionId: "no", kind: "reject_once" },
                ],
              },
            });
        });
      this.chunk("new answer");
      return { stopReason: "end_turn" } as T;
    }
    return {} as T;
  }
  chunk(text: string) {
    this.emit({
      method: "session/update",
      params: {
        sessionId: "remote-session",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text },
        },
      },
    });
  }
  notify(method: string, params: unknown) {
    this.calls.push({ method, params });
  }
  reply(id: string | number, result: unknown) {
    this.replies.push({ id, result });
    this.finish?.({ stopReason: "end_turn" });
  }
  reject() {}
  subscribe(listener: (message: RpcMessage) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  close() {
    this.closed = true;
    this.finish?.({ stopReason: "cancelled" });
  }
}
const selection = {
  profileId: "profile",
  model: "live-model",
  reasoningEffort: "none" as const,
};
function request(signal = new AbortController().signal): ModelRequest {
  return {
    sessionId: "chat" as ModelRequest["sessionId"],
    runId: "run" as ModelRequest["runId"],
    tools: [],
    signal,
    messages: [
      { id: "old", role: "user", content: "old question", createdAt: "" },
      { id: "new", role: "user", content: "new question", createdAt: "" },
    ],
  };
}
function setup(rpc: AcpFixture, binding?: ThreadBinding, allow = false) {
  const saved: ThreadBinding[] = [];
  const ports: RuntimePorts = {
    load: async () => binding,
    save: async (_, value) => {
      saved.push(value);
    },
    approve: async () => allow,
  };
  return { runtime: new AcpRuntime(() => rpc, ports, selection), saved };
}
async function collect(runtime: AcpRuntime, input = request()) {
  const events: AgentEvent[] = [];
  for await (const event of runtime.run(input)) events.push(event);
  return events;
}
describe("ACP adapter lifecycle", () => {
  it.each(["valid", "skip-required", "cancel"])("answers ACP forms using the active session (%s)", async scenario => {
    const rpc = new AcpFixture();
    rpc.form = { mode: "form", message: "Configure", sessionId: "remote-session", requestedSchema: {
      properties: { region: { type: "string", enum: ["us", "eu"] }, features: { type: "array", items: { enum: ["a", "b"] } } },
      required: ["features"],
    } };
    rpc.reject = () => { rpc.finish?.({ stopReason: "end_turn" }); };
    const runtime = new AcpRuntime(() => rpc, {
      load: async () => undefined, save: async () => {}, approve: async () => { throw new Error("unexpected approval"); },
      ask: async () => scenario === "cancel" ? null : { kind: "answers", answers: [
        { questionId: "q1", optionIds: [] },
        { questionId: "q2", optionIds: scenario === "valid" ? ["o2"] : [] },
      ] },
    }, selection);
    await collect(runtime);
    expect(rpc.calls[0]?.params.clientCapabilities.elicitation).toEqual({ form: {} });
    expect(rpc.replies).toEqual([{ id: 8, result: scenario === "valid"
      ? { action: "accept", content: { features: ["b"] } } : { action: "cancel" } }]);
  });
  it.each([true, false])("blocks duplicate submission after reopening (load supported %s)", async enabled => {
    const initial = setup(new AcpFixture());
    await collect(initial.runtime);
    const rpc = new AcpFixture();
    rpc.resume = enabled;
    const next = setup(rpc, initial.saved.at(-1));
    await expect(collect(next.runtime)).rejects.toThrow(/already been delivered/);
    expect(rpc.calls.map(call => call.method)).toEqual(["initialize"]);
    expect(next.saved).toEqual([]);
  });
  it.each([true, false])("never sends a lone replayed assistant response (load supported %s)", async enabled => {
    const rpc = new AcpFixture();
    rpc.resume = enabled;
    const { runtime } = setup(rpc, { threadId: "old-thread", lastMessageId: "old" });
    const value = request();
    await expect(collect(runtime, { ...value, messages: [
      value.messages[0]!, { ...value.messages[1]!, role: "assistant", content: "answer" },
    ] })).rejects.toThrow(/already been delivered/);
    expect(rpc.calls.map(call => call.method)).toEqual(["initialize"]);
  });
  it.each(["content", "attachment", "tool result"])("rejects a changed %s under the same ACP message id", async field => {
    const initial = setup(new AcpFixture());
    const value = request();
    const record = {
      ...value.messages[0]!, role: "tool" as const, toolCallId: "call", content: "recorded result",
    };
    const input = { ...value, messages: [record, value.messages[1]!] };
    await collect(initial.runtime, input);
    const rpc = new AcpFixture();
    const next = setup(rpc, initial.saved.at(-1));
    const latest = input.messages[1]!;
    const changed = {
      ...value, messages: [
        field === "tool result" ? { ...record, content: "different result" } : record,
        field === "attachment" ? { ...latest, attachments: [
          { id: "other", name: "notes.txt", mimeType: "text/plain", size: 123 },
        ] } : field === "content" ? { ...latest, content: "different" } : latest,
        { ...latest, id: "third", content: "follow up" },
      ],
    };
    await expect(collect(next.runtime, changed)).rejects.toThrow(/diverged/);
    expect(rpc.calls.map(call => call.method)).toEqual(["initialize"]);
    expect(next.saved).toEqual([]);
  });
  it("persists one history checkpoint on submission and completion, then sends only the new input", async () => {
    const initial = setup(new AcpFixture());
    await collect(initial.runtime);
    expect(initial.saved[0]?.historyHash).toMatch(/^[a-f0-9]{64}$/);
    expect(initial.saved[1]?.historyHash).toBe(initial.saved[0]?.historyHash);
    const rpc = new AcpFixture();
    const value = request();
    await collect(setup(rpc, initial.saved.at(-1)).runtime, {
      ...value, messages: [...value.messages,
        { ...value.messages[1]!, id: "answer", role: "assistant", content: "previous answer" },
        { ...value.messages[1]!, id: "third", content: "follow up" }],
    });
    expect(rpc.calls.map(call => call.method)).toEqual(["initialize", "session/load", "session/prompt"]);
    expect(rpc.calls.at(-1)?.params.prompt).toEqual([{ type: "text", text: "follow up" }]);
  });
  it.each([true, false])("respects a compiled ACP boundary (pinned %s)", async pinned => {
    const rpc = new AcpFixture();
    const { runtime } = setup(rpc, {
      threadId: "old", lastMessageId: "old", ...(pinned ? { requireSameThread: true as const } : {}),
    });
    const value = request();
    const result = collect(runtime, {
      ...value, messages: [value.messages[0]!, { ...value.messages[1]!, contextMode: "compiled" }],
    });
    if (pinned) {
      await expect(result).rejects.toThrow(/original CLI session/);
      expect(rpc.calls.map(call => call.method)).toEqual(["initialize"]);
    } else {
      await result;
      expect(rpc.calls.map(call => call.method)).toEqual(["initialize", "session/new", "session/prompt"]);
    }
  });
  it.each(["new", "load", "resume"])("sends without an unadvertised model setter on %s", async (kind) => {
    const rpc = new AcpFixture();
    const original = rpc.request.bind(rpc);
    rpc.request = async (method, params) => {
      const result = await original(method, params);
      if (method === "initialize" && kind === "resume")
        result.agentCapabilities.sessionCapabilities = { resume: {} };
      if (method === "session/" + kind)
        result.configOptions = [{ id: "mode", type: "select", category: "mode" }];
      if (method === "session/set_model") throw new Error("method not found");
      return result;
    };
    const prior = kind === "new" ? undefined : { threadId: "remote-session", lastMessageId: "old" };
    await collect(setup(rpc, prior).runtime);
    expect(rpc.calls.map(c => c.method)).toEqual(["initialize", "session/" + kind, "session/prompt"]);
  });

  it.each(["config", "legacy"].flatMap(kind => ["new", "load"].flatMap(action =>
    ["high", "low"].map(current => ({ kind, action, current })),
  )))("only changes mismatched effort on $action ($kind, $current)", async ({ kind, action, current }) => {
    const rpc = new AcpFixture();
    const original = rpc.request.bind(rpc);
    rpc.request = async (method, params) => {
      const value = await original(method, params);
      if (method === "session/" + action) {
        const effort = { id: "effort", category: "thought_level", type: "select",
          currentValue: current, options: [{ value: "high", name: "High" }, { value: "low", name: "Low" }] };
        value.configOptions = [effort];
        if (kind === "config") value.configOptions.push({
          id: "model", type: "select", currentValue: "live-model",
          options: [{ value: "live-model", name: "Current" }],
        });
        else value.models = { currentModelId: "live-model", availableModels: [] };
      }
      return value;
    };
    const runtime = new AcpRuntime(() => rpc, {
      load: async () => action === "new" ? undefined : { threadId: "remote-session", lastMessageId: "old" },
      save: async () => {}, approve: async () => false,
    }, { ...selection, cliReasoning: "high" });
    await collect(runtime);
    expect(rpc.calls.map(c => c.method)).toEqual(["initialize", "session/" + action,
      ...(current === "high" ? [] : ["session/set_config_option"]), "session/prompt"]);
    if (current === "low") expect(rpc.calls[2]?.params).toMatchObject({
      configId: "effort", value: "high", sessionId: "remote-session",
    });
  });

  it("uses the new model's notified effort levels and remembers subsequent changes", async () => {
    const rpc = new AcpFixture();
    const original = rpc.request.bind(rpc);
    const announce = (sessionId: string, value: string) => rpc.emit({
      method: "session/update", params: { sessionId, update: {
        sessionUpdate: "config_option_update",
        configOptions: [{ id: "effort", type: "select", category: "thought_level",
          currentValue: value, options: [{ value, name: value }] }],
      } },
    });
    rpc.request = async (method, params) => {
      const result = await original(method, params);
      if (method === "session/new") result.configOptions = [
        { id: "model", type: "select", currentValue: "other" },
      ];
      if (method === "session/set_config_option" && params.configId === "model") {
        announce("remote-session", "max");
        announce("unrelated", "low");
      }
      if (method === "session/prompt") announce("remote-session", "medium");
      return result;
    };
    const saved: ThreadBinding[] = [];
    const runtime = new AcpRuntime(() => rpc, {
      load: async () => undefined, save: async (_, row) => { saved.push(row); }, approve: async () => false,
    }, { ...selection, cliReasoning: "max" });
    await collect(runtime);
    expect(rpc.calls.filter(c => c.method === "session/set_config_option")
      .map(c => [c.params.configId, c.params.value])).toEqual([["model", "live-model"], ["effort", "max"]]);
    expect(saved.at(-1)?.adapterState).toMatchObject({ configOptions: [{ currentValue: "medium" }] });
  });

  it.each(["model", "effort"])("rejects a foreign reply to a %s change before prompting", async (stage) => {
    const rpc = new AcpFixture();
    const original = rpc.request.bind(rpc);
    rpc.request = async (method, params) => {
      const result = await original(method, params);
      if (method === "session/new") result.configOptions = [
        { id: "model", category: "model", type: "select" },
        { id: "effort", category: "thought_level", type: "select", options: [{ value: "low", name: "Low" }] },
      ];
      if (method === "session/set_config_option" && params.configId === stage)
        result.sessionId = "foreign";
      return result;
    };
    const runtime = new AcpRuntime(() => rpc, {
      load: async () => undefined, save: async () => {}, approve: async () => false,
    }, { ...selection, cliReasoning: "low" });
    await expect(collect(runtime)).rejects.toThrow(/different session/i);
    expect(rpc.calls.some(c => c.method === "session/prompt")).toBe(false);
  });

  it("restores the original ACP session when stopped before dispatching an edited prompt", async () => {
    const rpc = new AcpFixture();
    const controller = new AbortController();
    const prior = { threadId: "original", lastMessageId: "removed" };
    let stored: ThreadBinding | undefined = prior;
    const runtime = new AcpRuntime(() => rpc, {
      load: async () => stored,
      save: async (_, next) => { stored = next; controller.abort(); },
      restoreUnsent: async (_, pending, previous) => {
        expect(pending).toEqual(stored);
        stored = previous;
      },
      approve: async () => false,
    }, selection);
    const value = request(controller.signal);
    await expect(collect(runtime, {
      ...value, messages: [value.messages[0]!, { ...value.messages[1]!, previousLinkIds: ["removed"] }],
    })).rejects.toThrow();
    expect(controller.signal.aborted).toBe(true);
    expect(stored).toEqual(prior);
    expect(rpc.calls.some(({ method }) => method === "session/prompt")).toBe(false);
  });
  it.each(["session/load", "session/resume"])("does not send when %s returns a foreign session", async (resume) => {
    const rpc = new AcpFixture();
    const original = rpc.request.bind(rpc);
    rpc.request = async (method, params) => {
      const value = await original(method, params);
      if (method === "initialize" && resume === "session/resume")
        value.agentCapabilities.sessionCapabilities = { resume: {} };
      if (method === resume) value.sessionId = "other";
      return value;
    };
    const { runtime, saved } = setup(rpc, { threadId: "remote-session", lastMessageId: "old" });
    await expect(collect(runtime)).rejects.toThrow(/different/);
    expect(rpc.calls.map(({ method }) => method)).toEqual(["initialize", resume]);
    expect(saved).toEqual([]);
  });
  it("keeps the matching session title announced during setup out of the answer", async () => {
    const rpc = new AcpFixture();
    const requestRpc = rpc.request.bind(rpc);
    rpc.request = async (method, params) => {
      if (method === "session/new") {
        for (const sessionId of ["wrong", "remote-session"])
          rpc.emit({ method: "session/update", params: {
            sessionId, update: { sessionUpdate: "session_info_update", title: sessionId + " title" },
          } });
      }
      return requestRpc(method, params);
    };
    expect(await collect(setup(rpc).runtime)).toEqual([
      { type: "session-title", title: "remote-session title" },
      { type: "text-delta", text: "new answer" },
      { type: "completed" },
    ]);
  });
  it("resolves connector servers using the current run's scope", async () => {
    const rpc = new AcpFixture();
    let received: unknown;
    const input = { ...request(), projectId: "scope-project" };
    const runtime = new AcpRuntime(
      () => rpc,
      {
        load: async () => undefined,
        save: async () => {},
        approve: async () => true,
        mcpServers: async (context) => {
          received = context;
          return [];
        },
      },
      selection,
    );
    await collect(runtime, input);
    expect(received).toBe(input);
  });
  it("resumes without displaying replay, selects a legacy model, persists completion", async () => {
    const rpc = new AcpFixture();
    const original = rpc.request.bind(rpc);
    rpc.request = async (method, params) => {
      const result = await original(method, params);
      if (method === "session/load")
        result.models = { currentModelId: "other", availableModels: [{ modelId: "live-model", name: "Live" }] };
      return result;
    };
    const { runtime, saved } = setup(rpc, {
      threadId: "remote-session",
      lastMessageId: "old",
    });
    const events = await collect(runtime);
    expect(events).toEqual([
      { type: "text-delta", text: "new answer" },
      { type: "completed" },
    ]);
    expect(
      rpc.calls.find((c) => c.method === "session/prompt")?.params.prompt[0]
        .text,
    ).toBe("new question");
    expect(
      rpc.calls.find((c) => c.method === "session/set_model")?.params.modelId,
    ).toBe("live-model");
    expect(saved.map((s) => Boolean(s.pending))).toEqual([true, false]);
    expect(rpc.closed).toBe(true);
  });
  it("uses full conversation when the server cannot load sessions", async () => {
    const rpc = new AcpFixture();
    rpc.resume = false;
    await collect(
      setup(rpc, { threadId: "old-session", lastMessageId: "old" }).runtime,
    );
    expect(rpc.calls.some((c) => c.method === "session/load")).toBe(false);
    expect(
      rpc.calls.find((c) => c.method === "session/prompt")?.params.prompt[0]
        .text,
    ).toContain("old question");
    const text = rpc.calls.at(-1)?.params.prompt[0].text;
    expect(text).toContain("Read-only conversation history");
    expect(text).toMatch(/Current user input:\s+new question$/);
  });
  it.each([true, false])(
    "returns only the user's one-time permission decision (%s)",
    async (allow) => {
      const rpc = new AcpFixture();
      rpc.permission = true;
      await collect(setup(rpc, undefined, allow).runtime);
      expect(rpc.replies[0].result.outcome).toEqual({
        outcome: "selected",
        optionId: allow ? "yes" : "no",
      });
    },
  );
  it("uses the confirmed canvas allow mode for an Agent permission request", async () => {
    const rpc = new AcpFixture();
    rpc.permission = true;
    await collect(setup(rpc, undefined, false).runtime, {
      ...request(),
      workspaceGuard: "allow",
    });
    expect(rpc.replies[0].result.outcome).toEqual({
      outcome: "selected",
      optionId: "yes",
    });
  });
  it("does not replay an unconfirmed turn", async () => {
    const rpc = new AcpFixture();
    await expect(
      collect(
        setup(rpc, {
          threadId: "remote-session",
          lastMessageId: "old",
          pending: true,
        }).runtime,
      ),
    ).rejects.toThrow("unconfirmed");
    expect(rpc.calls.some((c) => c.method === "session/prompt")).toBe(false);
    expect(rpc.closed).toBe(true);
  });
  it.each(["session/load", "session/new"])("ignores late configuration for a different session during %s", async (setupMethod) => {
    const rpc = new AcpFixture();
    const original = rpc.request.bind(rpc);
    rpc.request = async (method, params) => {
      if (method === setupMethod) {
        for (const sessionId of ["remote-session", "other"])
          rpc.emit({ method: "session/update", params: {
            sessionId, update: {
              sessionUpdate: "config_option_update",
              configOptions: [{ id: sessionId, type: "select", category: "mode" }],
            },
          } });
      }
      return original(method, params);
    };
    const { runtime, saved } = setup(rpc, setupMethod === "session/load"
      ? { threadId: "remote-session", lastMessageId: "old" } : undefined);
    await collect(runtime);
    expect(saved.at(-1)?.adapterState).toMatchObject({ configOptions: [{ id: "remote-session" }] });
  });
  it("rejects a foreign terminal result without waiting for another response", async () => {
    const rpc = new AcpFixture();
    const original = rpc.request.bind(rpc);
    rpc.request = async (method, params) => {
      const result = await original(method, params);
      if (method === "session/prompt") result.sessionId = "other";
      return result;
    };
    const { runtime, saved } = setup(rpc);
    await expect(collect(runtime, request(AbortSignal.timeout(500)))).rejects.toThrow(/different session/i);
    expect(saved.at(-1)?.pending).toBe(true);
    expect(rpc.closed).toBe(true);
  });
  it.each(["cancelled", "end_turn", "unavailable", "foreign"])(
    "only allows an edit after a confirmed ACP stop (%s)",
    async (stopReason) => {
      const rpc = new AcpFixture();
      rpc.wait = true;
      const controller = new AbortController();
      const { runtime, saved } = setup(rpc);
      const notify = rpc.notify.bind(rpc);
      rpc.notify = (method, params) => {
        notify(method, params);
        if (stopReason === "foreign")
          setTimeout(() => rpc.finish?.({ stopReason: "cancelled", sessionId: "other" }), 10);
        else if (stopReason !== "unavailable")
          setTimeout(() => rpc.finish?.({ stopReason }), 10);
      };
      const running = collect(runtime, request(controller.signal));
      const rejection = expect(running).rejects.toThrow();
      await new Promise((resolve) => setTimeout(resolve, 5));
      controller.abort();
      await rejection;
      expect(rpc.calls.filter(({ method }) => method === "session/cancel")).toHaveLength(1);
      expect(rpc.closed).toBe(true);
      const next = new AcpFixture();
      const edit = collect(setup(next, saved.at(-1)).runtime, {
        ...request(),
        messages: [
          request().messages[0]!,
          { ...request().messages[1]!, id: "edited", content: "replacement", previousLinkIds: ["new"] },
        ],
      });
      if (stopReason === "cancelled") {
        await edit;
        expect(next.calls.some(({ method }) => method === "session/load")).toBe(false);
        expect(next.calls.some(({ method }) => method === "session/new")).toBe(true);
        const prompts = next.calls.filter(({ method }) => method === "session/prompt");
        expect(prompts).toHaveLength(1);
        expect(prompts[0]?.params.prompt[0].text).toContain("old question");
        expect(prompts[0]?.params.prompt[0].text).toContain("replacement");
        expect(prompts[0]?.params.prompt[0].text).not.toContain("new question");
      } else {
        await expect(edit).rejects.toThrow("unconfirmed");
        expect(next.calls.some(({ method }) => method === "session/prompt")).toBe(false);
      }
    },
  );
  it("cancels a waiting prompt and releases the connection", async () => {
    const rpc = new AcpFixture();
    rpc.wait = true;
    const controller = new AbortController();
    const promise = collect(setup(rpc).runtime, request(controller.signal));
    const rejected = expect(promise).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 5));
    controller.abort();
    await rejected;
    expect(rpc.calls.some((c) => c.method === "session/cancel")).toBe(true);
    expect(rpc.closed).toBe(true);
  });
});
