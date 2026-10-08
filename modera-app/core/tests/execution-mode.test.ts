import { describe, expect, it, vi } from "vitest";
import type { AgentToolExecutor, Conversation, RunId, SessionId, ToolDefinition } from "@modera/contracts";
import { planningExecutor } from "../apps/desktop/src/main/services/execution-mode";
import { ConversationService } from "../apps/desktop/src/main/services/conversation-service";

describe("execution modes", () => {
  it("keeps write tools unavailable even when invoked without being offered", async () => {
    const tool = (id: string): ToolDefinition => ({ id, title: id, description: id, inputSchema: {}, requiredPermissions: [] });
    const execute = vi.fn(async () => "ok");
    const executor = { definitions: () => [tool("workspace_read"), tool("grep_search"), tool("web_search"), tool("ask_user_question"), tool("terminal_execute")], guidance: () => [], title: (name: string) => name, completedCall: () => undefined, execute } satisfies AgentToolExecutor;
    const guarded = planningExecutor(executor);
    const context = { sessionId: "session", runId: "run", signal: new AbortController().signal };
    expect(guarded.definitions(context).map(item => item.id)).toEqual(["workspace_read", "grep_search", "web_search", "ask_user_question"]);
    expect(() => guarded.execute({ id: "call", name: "terminal_execute", input: {} }, context)).toThrow("unavailable in plan mode");
    expect(execute).not.toHaveBeenCalled();
    await expect(guarded.execute({ id: "read", name: "web_search", input: {} }, context)).resolves.toBe("ok");
    await expect(guarded.execute({ id: "question", name: "ask_user_question", input: { question: "Which existing app?", options: ["Extend it", "Replace it"] } }, context)).resolves.toBe("ok");
  });

  it("persists goal status, pauses safely, and applies a bounded continuation budget", async () => {
    const records = new Map<SessionId, Conversation>();
    const service = new ConversationService({ list: async () => [...records.values()], get: async id => records.get(id) ?? null, save: async value => { records.set(value.id, value); } });
    const conversation = await service.create("project");
    await service.beginRun(conversation.id, "project", { id: "first", role: "user", content: "Verify the release", executionMode: "goal", createdAt: "now" }, { version: 1, runId: "run-0" as RunId, status: "starting", phase: "model", startedAt: "now", updatedAt: "now" });
    expect((await service.get(conversation.id))?.goal).toMatchObject({ objective: "Verify the release", status: "active", iterations: 0 });
    await service.update(conversation.id, { goalAction: "pause" });
    expect(await service.settleGoal(conversation.id, "project", "run-0" as RunId, false)).toMatchObject({ status: "paused", iterations: 0 });
    await service.update(conversation.id, { goalAction: "resume" });
    for (let index = 0; index < 8; index++) await service.settleGoal(conversation.id, "project", `run-${index}` as RunId, false);
    expect((await service.get(conversation.id))?.goal).toMatchObject({ status: "budget-limited", iterations: 8 });
    await service.update(conversation.id, { goalAction: "resume" });
    expect((await service.get(conversation.id))?.goal).toMatchObject({ status: "active", iterations: 0 });
  });
});
