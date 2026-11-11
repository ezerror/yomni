const NOW = "2026-11-01T00:00:00.000Z";
import { describe, expect, it } from "vitest";
import type { RunId } from "@yomni/contracts";
import { randomUUID } from "node:crypto";
import {
  goalCompletionSignal,
  executionModeInstructions,
} from "../src/execution-mode";
import { conversationOwner } from "../../../tools/test-fixtures/conversation-owner";

describe("execution modes", () => {
  it("provides instructions for the selected execution mode", () => {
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
      goalCompletionSignal("Verification complete. [[YOMNI_GOAL_COMPLETE]]"),
    ).toBe(true);
    expect(goalCompletionSignal("目标尚未完成，还差两个文件。")).toBe(false);
    expect(goalCompletionSignal("目标已完成，但仍有两项未完成。")).toBe(false);
    expect(goalCompletionSignal("完成了 8 个文件，还需继续。")).toBe(false);
  });
  it("persists goal status, pauses safely, and applies a bounded continuation budget", async () => {
    const { conversations: service } = await conversationOwner();
    const runId = randomUUID() as RunId;
    const conversation = await service.create("project");
    await service.beginRun(
      conversation.id,
      "project",
      {
        id: "first",
        role: "user",
        content: "Verify the release",
        executionMode: "goal",
        createdAt: NOW,
      },
      {
        version: 1,
        runId,
        status: "starting",
        phase: "model",
        startedAt: NOW,
        updatedAt: NOW,
      },
    );
    expect((await service.get(conversation.id))?.goal).toMatchObject({
      objective: "Verify the release",
      status: "active",
      iterations: 0,
      startMessageId: "first",
      startedAt: NOW,
    });
    await service.update(conversation.id, { goalAction: "pause" });
    expect(
      await service.settleGoal(conversation.id, "project", runId, false),
    ).toMatchObject({ status: "paused", iterations: 0 });
    await service.update(conversation.id, { goalAction: "resume" });
    for (let index = 0; index < 8; index++)
      await service.settleGoal(
        conversation.id,
        "project",
        randomUUID() as RunId,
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
      randomUUID() as RunId,
      false,
    );
    expect((await service.get(conversation.id))?.goal).toMatchObject({
      status: "active",
      iterations: 9,
      cycleIterations: 1,
    });
  });
});
