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
    expect(result.daily.reduce((sum, day) => sum + day.durationMs, 0)).toBe(
      result.totalDurationMs,
    );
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
      value: { usd: 45.6, priced: 1, unpriced: 1 },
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

describe("API reference value", () => {
  const now = new Date("2026-12-14T12:00:00");
  const today = { createdAt: "2026-12-14T10:00:00" };

  it("uses separate input, cache read, cache write and inclusive output rates", () => {
    const result = aggregate(
      [
        record({
          ...today,
          model: "openai-codex/gpt-6.2-sol",
          inputTokens: 100_000,
          cacheReadTokens: 40_000,
          cacheWriteTokens: 10_000,
          outputTokens: 20_000,
          reasoningTokens: 14_000,
        }),
      ],
      now,
    );
    // (50k × 2 + 40k × 0.1 + 10k × 2.5 + 20k × 10) / 1M
    expect(result.value).toEqual({ usd: 0.329, priced: 1, unpriced: 0 });
    for (const group of [
      result.today,
      result.daily[0],
      result.models[0],
      result.profiles[0],
    ])
      expect(group?.value).toEqual(result.value);
  });

  it("keeps unpriced requests visible and splits days without changing history", () => {
    const known = record({
      ...today,
      model: "DeepSeek-Flash",
      inputTokens: 10000,
      cacheReadTokens: 5000,
      outputTokens: 1000,
    });
    const missing = record({ ...today, model: "deepseek-flash-custom" });
    const records = [known, missing, record({ model: "my-proxy/gpt-6.2-sol" })];
    const result = aggregate(records, now);
    expect(result.today.value).toEqual({
      usd: 0.00273,
      priced: 1,
      unpriced: 1,
    });
    expect(result.value.unpriced).toBe(2);
    expect(result.daily[0]?.value).toEqual({ usd: 0, priced: 0, unpriced: 1 });
    expect(aggregate(records, now)).toEqual(result);
    expect(known).not.toHaveProperty("value");
  });

  it("rejects missing rates and impossible cache counters, retaining very small values", () => {
    const day = (overrides: Partial<UsageRecord>) =>
      aggregate(
        [
          record({
            ...today,
            model: "deepseek-flash",
            ...overrides,
          }),
        ],
        now,
      ).today.value;
    expect(day({ cacheReadTokens: 101 }).unpriced).toBe(1);
    expect(day({ cacheWriteTokens: 5 }).unpriced).toBe(1);
    expect(
      day({
        inputTokens: 1,
        cacheReadTokens: 1,
        outputTokens: 0,
        reasoningTokens: 0,
      }).usd,
    ).toBeCloseTo(0.000000006, 12);
    expect(day({ model: "gpt-6.2-sol-2026-12-14" }).priced).toBe(1);
    expect(day({ model: "gpt-6.2-sol-fast" }).unpriced).toBe(1);
    expect(day({ model: "constructor" }).unpriced).toBe(1);
  });
});
