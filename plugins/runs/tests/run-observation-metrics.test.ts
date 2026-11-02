import { expect, it } from "vitest";
import { buildRunObservation } from "../src/run-observation";

it("exposes persisted metrics without exposing system messages", () => {
  const event = buildRunObservation(
    {
      projectId: "p",
      sessionId: "s",
      runId: "r",
      profileId: "openai",
      reasoningEffort: "high",
    },
    [
      {
        id: "system",
        role: "system",
        content: "secret",
        createdAt: "2026-09-20T00:00:00Z",
      },
      {
        id: "user",
        role: "user",
        content: "hello",
        createdAt: "2026-09-20T00:00:01Z",
      },
      {
        id: "assistant",
        role: "assistant",
        content: "hi",
        createdAt: "2026-09-20T00:00:02Z",
        outcome: "completed",
        metrics: {
          model: "m",
          durationMs: 10,
          thinkingDurationMs: 0,
          thinkingTokens: 0,
          thinkingTokensEstimated: true,
          usage: { inputTokens: 5, outputTokens: 2 },
          usageSource: "provider",
        },
      },
    ],
    "user",
  );
  expect(event?.messages).toHaveLength(2);
  expect(event).toMatchObject({
    profileId: "openai",
    reasoningEffort: "high",
    completedAt: "2026-09-20T00:00:02Z",
    outcome: "completed",
    metrics: {
      usageSource: "provider",
      usage: { inputTokens: 5, outputTokens: 2 },
    },
  });
  expect(event?.messages[1]).toMatchObject({ id: "assistant", text: "hi" });
});
