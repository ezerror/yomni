import { describe, expect, it, vi } from "vitest";
import type {
  AgentToolExecutor,
  Conversation,
  RunId,
  SessionId,
  ToolDefinition,
} from "@modera/contracts";
import {
  approvedPlanInHistory,
  goalCompletionSignal,
  planningExecutor,
} from "../apps/desktop/src/main/services/execution-mode";
import { ConversationService } from "../apps/desktop/src/main/services/conversation-service";

describe("execution modes", () => {
  it("recognizes explicit goal completion while rejecting partial or negated reports", () => {
    expect(
      goalCompletionSignal(
        "已复核，目标达成，结果稳定：\n\n列举显示 10 个文件。",
      ),
    ).toBe(true);
    expect(goalCompletionSignal("Goal completed. Verified 10 files.")).toBe(
      true,
    );
    expect(
      goalCompletionSignal("Verification complete. [[MODERA_GOAL_COMPLETE]]"),
    ).toBe(true);
    expect(goalCompletionSignal("目标尚未完成，还差两个文件。")).toBe(false);
    expect(goalCompletionSignal("目标已完成，但仍有两项未完成。")).toBe(false);
    expect(goalCompletionSignal("完成了 8 个文件，还需继续。")).toBe(false);
  });
  it("keeps write tools unavailable even when invoked without being offered", async () => {
    const tool = (id: string): ToolDefinition => ({
      id,
      title: id,
      description: id,
      inputSchema: {},
      requiredPermissions: [],
    });
    const execute = vi.fn(async (call: { name: string }) =>
      call.name === "approve_plan" ? JSON.stringify({ approved: true }) : "ok",
    );
    const executor = {
      definitions: () => [
        tool("filesystem_read"),
        tool("grep_search"),
        tool("web_search"),
        tool("ask_user_question"),
        tool("approve_plan"),
        tool("terminal_execute"),
      ],
      guidance: () => [],
      title: (name: string) => name,
      completedCall: () => undefined,
      execute,
    } satisfies AgentToolExecutor;
    const guarded = planningExecutor(executor);
    const context = {
      sessionId: "session",
      runId: "run",
      signal: new AbortController().signal,
    };
    expect(guarded.definitions(context).map((item) => item.id)).toEqual([
      "filesystem_read",
      "grep_search",
      "web_search",
      "ask_user_question",
      "approve_plan",
    ]);
    await expect(
      guarded.execute(
        { id: "call", name: "terminal_execute", input: {} },
        context,
      ),
    ).rejects.toThrow("unavailable in plan mode");
    expect(execute).not.toHaveBeenCalled();
    await expect(
      guarded.execute({ id: "read", name: "web_search", input: {} }, context),
    ).resolves.toBe("ok");
    await expect(
      guarded.execute(
        {
          id: "question",
          name: "ask_user_question",
          input: {
            question: "Which existing app?",
            options: ["Extend it", "Replace it"],
          },
        },
        context,
      ),
    ).resolves.toBe("ok");
    await expect(
      guarded.execute(
        { id: "approval", name: "approve_plan", input: { plan: "# Plan" } },
        context,
      ),
    ).resolves.toContain('"approved":true');
    expect(guarded.isApproved()).toBe(true);
    expect(guarded.definitions(context).map((item) => item.id)).toContain(
      "terminal_execute",
    );
    await expect(
      guarded.execute(
        { id: "write", name: "terminal_execute", input: {} },
        context,
      ),
    ).resolves.toBe("ok");
  });

  it("keeps writes locked when plan approval is declined or malformed", async () => {
    const tool = (id: string): ToolDefinition => ({
      id,
      title: id,
      description: id,
      inputSchema: {},
      requiredPermissions: [],
    });
    for (const result of [
      '{"approved":false}',
      '{"error":"cancelled"}',
      "invalid",
    ]) {
      const executor = {
        definitions: () => [tool("approve_plan"), tool("filesystem_create")],
        guidance: () => [],
        title: (name: string) => name,
        completedCall: () => undefined,
        execute: vi.fn(async () => result),
      } satisfies AgentToolExecutor;
      const guarded = planningExecutor(executor);
      const context = {
        sessionId: "session",
        runId: "run",
        signal: new AbortController().signal,
      };
      await guarded.execute(
        { id: "approval", name: "approve_plan", input: { plan: "# Plan" } },
        context,
      );
      expect(guarded.isApproved()).toBe(false);
      expect(guarded.definitions(context).map((item) => item.id)).toEqual([
        "approve_plan",
      ]);
      await expect(
        guarded.execute(
          { id: "write", name: "filesystem_create", input: {} },
          context,
        ),
      ).rejects.toThrow("unavailable in plan mode");
    }
  });

  it("restores approval only from a paired tool result in the current turn", () => {
    const now = "2026-01-01T00:00:00.000Z";
    const user = {
      id: "user",
      role: "user" as const,
      content: "Make a plan",
      executionMode: "plan" as const,
      createdAt: now,
    };
    const call = {
      id: "approval",
      name: "approve_plan",
      input: { plan: "# Plan" },
    };
    const assistant = {
      id: "assistant",
      role: "assistant" as const,
      content: "",
      createdAt: now,
      toolCalls: [call],
    };
    const result = {
      id: "result",
      role: "tool" as const,
      content: '{"approved":true}',
      toolCallId: "approval",
      createdAt: now,
    };
    expect(approvedPlanInHistory([user, assistant, result])).toBe(true);
    expect(approvedPlanInHistory([user, result])).toBe(false);
    expect(
      approvedPlanInHistory([user, assistant, result, { ...user, id: "next" }]),
    ).toBe(false);
  });

  it("persists goal status, pauses safely, and applies a bounded continuation budget", async () => {
    const records = new Map<SessionId, Conversation>();
    const service = new ConversationService({
      list: async () => [...records.values()],
      get: async (id) => records.get(id) ?? null,
      save: async (value) => {
        records.set(value.id, value);
      },
    });
    const conversation = await service.create("project");
    await service.beginRun(
      conversation.id,
      "project",
      {
        id: "first",
        role: "user",
        content: "Verify the release",
        executionMode: "goal",
        createdAt: "now",
      },
      {
        version: 1,
        runId: "run-0" as RunId,
        status: "starting",
        phase: "model",
        startedAt: "now",
        updatedAt: "now",
      },
    );
    expect((await service.get(conversation.id))?.goal).toMatchObject({
      objective: "Verify the release",
      status: "active",
      iterations: 0,
      startMessageId: "first",
      startedAt: "now",
    });
    await service.update(conversation.id, { goalAction: "pause" });
    expect(
      await service.settleGoal(
        conversation.id,
        "project",
        "run-0" as RunId,
        false,
      ),
    ).toMatchObject({ status: "paused", iterations: 0 });
    await service.update(conversation.id, { goalAction: "resume" });
    for (let index = 0; index < 8; index++)
      await service.settleGoal(
        conversation.id,
        "project",
        `run-${index}` as RunId,
        false,
      );
    expect((await service.get(conversation.id))?.goal).toMatchObject({
      status: "budget-limited",
      iterations: 8,
    });
    await service.update(conversation.id, { goalAction: "resume" });
    expect((await service.get(conversation.id))?.goal).toMatchObject({
      status: "active",
      iterations: 8,
      cycleIterations: 0,
    });
    await service.settleGoal(
      conversation.id,
      "project",
      "run-after-resume" as RunId,
      false,
    );
    expect((await service.get(conversation.id))?.goal).toMatchObject({
      status: "active",
      iterations: 9,
      cycleIterations: 1,
    });
  });
});
