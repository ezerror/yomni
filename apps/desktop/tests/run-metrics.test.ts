import { describe, expect, it, vi } from "vitest";
import {
  RunMetricsTracker,
  estimateTokens,
} from "../src/main/services/run-metrics";

describe("run metrics", () => {
  it("matches whole-text estimates for every UTF-16 delta boundary without rounding chunks", () => {
    const text = "abc中文😀\ud83dX\udc00def👨‍👩‍👧‍👦end";
    const reference = (value: string) => {
      const ascii = value.match(/[\x00-\x7f]/g)?.length ?? 0;
      return Math.ceil(ascii / 4 + [...value].length - ascii);
    };
    expect(estimateTokens(text)).toBe(reference(text));
    for (let split = 0; split <= text.length; split++) {
      const tracker = new RunMetricsTracker("test", text);
      tracker.setContext({ inputTokens: 100, inputBudget: 1000 }, true);
      tracker.addThinking(text.slice(0, split));
      tracker.addThinking(text.slice(split));
      expect(tracker.snapshot().thinkingTokens).toBe(reference(text));
      expect(tracker.snapshot().context?.outputTokens).toBe(reference(text));
      expect(tracker.snapshot().usage).toMatchObject({
        inputTokens: reference(text),
        outputTokens: reference(text),
      });
    }
    const tracker = new RunMetricsTracker("test", "");
    tracker.addText("abc\ud83d");
    tracker.addThinking("\ude00d");
    expect(tracker.snapshot().usage.outputTokens).toBe(reference("abc😀d"));
  });
  it("retains the first non-empty text timestamp across later snapshots", () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    try {
      const tracker = new RunMetricsTracker("test", "");
      tracker.addText("");
      expect(tracker.snapshot().firstTextAt).toBeUndefined();
      tracker.addText("first");
      clock.mockReturnValue(1_700_000_001_000);
      tracker.addText("second");
      expect(tracker.snapshot().firstTextAt).toBe("2023-11-14T22:13:20.000Z");
    } finally {
      clock.mockRestore();
    }
  });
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
