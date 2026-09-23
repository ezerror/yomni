import { describe, expect, it, vi } from "vitest";
import { RunMetricsTracker } from "../apps/desktop/src/main/services/run-metrics";

describe("run metrics", () => {
  it("updates context while streaming and resets only the current request output", () => {
    const tracker = new RunMetricsTracker("test", "");
    tracker.setContext({ inputTokens: 100, inputBudget: 1000 }, true);
    tracker.addThinking("abcdefgh");
    expect(tracker.snapshot().context?.outputTokens).toBe(2);
    tracker.addText("abcdefgh");
    expect(tracker.snapshot().context?.outputTokens).toBe(4);
    tracker.setContext({ inputTokens: 110, inputBudget: 1000 }, true);
    expect(tracker.snapshot().context?.outputTokens).toBe(0);
    tracker.setContext({
      inputTokens: 110,
      inputBudget: 1000,
      usage: { inputTokens: 95, outputTokens: 8 },
    });
    expect(tracker.snapshot().context?.outputTokens).toBe(8);
  });
  it("uses provider counts without adding cached or reasoning tokens twice", () => {
    let now = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    try {
      const tracker = new RunMetricsTracker("test", "你好");
      now = 100;
      tracker.addThinking("思考");
      now = 500;
      tracker.addText("回答");
      now = 1000;
      expect(tracker.snapshot()).toMatchObject({
        usageSource: "estimate",
        thinkingDurationMs: 400,
        thinkingTokensEstimated: true,
      });
      tracker.setUsage({
        inputTokens: 100,
        outputTokens: 20,
        cacheReadTokens: 60,
        reasoningTokens: 10,
      });
      expect(tracker.snapshot()).toMatchObject({
        durationMs: 1000,
        usageSource: "provider",
        thinkingTokens: 10,
        thinkingTokensEstimated: false,
        usage: { inputTokens: 100, outputTokens: 20 },
      });
    } finally {
      clock.mockRestore();
    }
  });
});
