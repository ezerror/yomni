import { describe, expect, it } from "vitest";
import { aggregate, type UsageRecord } from "../src/statistics";

const record = (overrides: Partial<UsageRecord>): UsageRecord => ({
  projectId: "p",
  sessionId: "s",
  runId: "r",
  createdAt: "2026-09-18T08:00:00.000Z",
  model: "model",
  durationMs: 60_000,
  inputTokens: 100,
  outputTokens: 20,
  cacheReadTokens: 70,
  cacheWriteTokens: 0,
  reasoningTokens: 5,
  ...overrides,
});

describe("usage statistics", () => {
  it("does not double count cache tokens and computes streaks", () => {
    const result = aggregate(
      [
        record({
          runId: "a",
          createdAt: "2026-09-18T08:00:00",
          durationMs: 90_000,
        }),
        record({
          runId: "b",
          createdAt: "2026-09-19T08:00:00",
          inputTokens: 50,
          outputTokens: 10,
        }),
        record({
          runId: "c",
          createdAt: "2026-09-20T08:00:00",
          inputTokens: 20,
          outputTokens: 5,
          model: "model-pro",
          profileId: "anthropic",
          profileName: "Claude 主配置",
          reasoningEffort: "high",
          tools: [{ owner: "yomni.filesystem", tool: "filesystem_read" }],
        }),
      ],
      new Date("2026-09-20T12:00:00"),
    );
    expect(result.totalTokens).toBe(205);
    expect(result.cacheReadTokens).toBe(210);
    expect(result.peakTokens).toBe(120);
    expect(result.currentStreak).toBe(3);
    expect(result.longestStreak).toBe(3);
    expect(result.longestDurationMs).toBe(90_000);
    expect(result.daily.reduce((sum, day) => sum + day.durationMs, 0)).toBe(result.totalDurationMs);
    expect(result.models.map((item) => item.name)).toEqual([
      "model",
      "model-pro",
    ]);
    expect(result.profiles[0]).toMatchObject({ name: "default", runs: 2 });
    expect(result.profiles[1]).toMatchObject({
      name: "Claude 主配置",
      runs: 1,
    });
    expect(result.efforts[0]).toMatchObject({ name: "unknown", runs: 2 });
    expect(result.tools[0]).toMatchObject({
      owner: "yomni.filesystem",
      tool: "filesystem_read",
      runs: 1,
    });
  });

  it("partitions today's tokens and ranks today's models by profile", () => {
    const now = new Date("2026-10-19T12:00:00");
    const result = aggregate(
      [
        record({
          createdAt: "2026-10-19T08:00:00",
          profileName: "Claude Code",
          model: "claude-opus-5-5",
          inputTokens: 120_500_000,
          outputTokens: 500_000,
          cacheReadTokens: 118_000_000,
          cacheWriteTokens: 2_000_000,
          reasoningTokens: 60_000,
        }),
        record({
          createdAt: "2026-10-19T09:00:00",
          profileName: "Grok Build",
          model: "grok-4.7-build-fast",
          inputTokens: 10_771_000,
          outputTokens: 144_400,
          cacheReadTokens: 10_000_000,
          cacheWriteTokens: 600_000,
          reasoningTokens: 10_400,
        }),
        record({ createdAt: "2026-10-18T12:00:00" }),
      ],
      now,
    );
    expect(result.today).toEqual({
      date: "2026-10-19",
      tokens: 131_915_400,
      inputTokens: 671_000,
      outputTokens: 574_000,
      cacheReadTokens: 128_000_000,
      cacheWriteTokens: 2_600_000,
      reasoningTokens: 70_400,
      groups: [
        {
          name: "Claude Code",
          tokens: 121_000_000,
          models: [{ name: "claude-opus-5-5", tokens: 121_000_000 }],
        },
        {
          name: "Grok Build",
          tokens: 10_915_400,
          models: [{ name: "grok-4.7-build-fast", tokens: 10_915_400 }],
        },
      ],
    });
    expect(result.totalTokens).toBe(131_915_520);
  });

  it("keeps older records within totals and groups unnamed profiles", () => {
    const now = new Date("2026-10-19T12:00:00");
    const { today } = aggregate(
      [
        record({
          createdAt: "2026-10-19T08:00:00",
          profileId: "opaque-profile-id",
          inputTokens: 20,
          outputTokens: 5,
          cacheReadTokens: 25,
          cacheWriteTokens: 7,
          reasoningTokens: 10,
        }),
      ],
      now,
    );
    expect(today).toMatchObject({
      tokens: 25,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 20,
      cacheWriteTokens: 0,
      reasoningTokens: 5,
      groups: [
        { name: "", tokens: 25, models: [{ name: "model", tokens: 25 }] },
      ],
    });
    expect(aggregate([], now).today).toMatchObject({ tokens: 0, groups: [] });
  });
});
