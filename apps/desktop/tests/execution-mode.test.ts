import { describe, expect, it } from "vitest";
import type { Conversation, RunId, SessionId } from "@anypal/contracts";
import {
  goalCompletionSignal,
  executionModeInstructions,
} from "../src/main/services/execution-mode";
import { startRunSchema } from "../src/main/ipc/schemas";
import { ConversationService } from "../src/main/services/conversation-service";

describe("execution modes", () => {
  it("accepts current modes and rejects a removed mode at the input boundary", () => {
    const request = {
      sessionId: "00000000-0000-4000-8000-000000000001",
      projectId: "project",
      content: "Continue",
      selection: {
        profileId: "00000000-0000-4000-8000-000000000002",
        model: "model",
        reasoningEffort: "medium",
      },
    };
    for (const executionMode of [undefined, "default", "goal"])
      expect(
        startRunSchema.safeParse({ ...request, executionMode }).success,
      ).toBe(true);
    expect(
      startRunSchema.safeParse({ ...request, executionMode: "plan" }).success,
    ).toBe(false);
    expect(executionModeInstructions("default")).toBeUndefined();
    expect(executionModeInstructions("goal")).toContain("Goal mode is active");
  });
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
      goalCompletionSignal("Verification complete. [[PAL_GOAL_COMPLETE]]"),
    ).toBe(true);
    expect(goalCompletionSignal("目标尚未完成，还差两个文件。")).toBe(false);
    expect(goalCompletionSignal("目标已完成，但仍有两项未完成。")).toBe(false);
    expect(goalCompletionSignal("完成了 8 个文件，还需继续。")).toBe(false);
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
