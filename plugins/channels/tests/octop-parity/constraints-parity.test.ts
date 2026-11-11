/**
 * Adapted behavior cases: octop-gateway 1.0.0 tests/test_constraints.py.
 * MIT License — Copyright (c) 2026 Octop
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  constraintsFor,
  defaultConstraints,
  placeholderText,
  toolHintMessage,
  RateLimiter,
  ReplyTimeoutGuard,
  TypingKeepalive,
  type ChannelConstraints,
} from "../../src/channel-constraints";
import type { ChannelAccount } from "../../src/types";

const account = (
  custom: Partial<ChannelConstraints> = {},
  patch: Partial<ChannelAccount> = {},
): ChannelAccount => ({
  id: "constraints",
  kind: "wecom",
  name: "test",
  enabled: true,
  projectId: "project",
  fields: { constraints: custom },
  selection: { profileId: "test", model: "test", reasoningEffort: "medium" },
  responseMode: "stream",
  showThinking: false,
  showToolHints: true,
  ...patch,
});
const signal = () => new AbortController().signal;
beforeEach(() =>
  vi.useFakeTimers({
    toFake: ["Date", "performance", "setTimeout", "clearTimeout"],
  }),
);
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Octop constraints parity", () => {
  // Reference: tests/test_constraints.py/TestChannelConstraintsDefaults (all nine functions).
  describe("TestChannelConstraintsDefaults", () => {
    it.each([
      ["test_reply_timeout_default", "reply_timeout", 0],
      ["test_send_rate_limit_default_none", "send_rate_limit", null],
      [
        "test_typing_keepalive_interval_default",
        "typing_keepalive_interval",
        0,
      ],
      ["test_timeout_strategy_default", "timeout_strategy", "none"],
      ["test_tool_hint_throttle_default", "tool_hint_throttle", 6],
      ["test_show_tool_hints_default_true", "show_tool_hints", true],
      [
        "test_tool_hint_template_default",
        "tool_hint_template",
        "Calling tool: {tool_name}",
      ],
      ["test_show_thinking_default_false", "show_thinking", false],
    ] as const)("%s", (_name, key, expected) =>
      expect(defaultConstraints()[key]).toEqual(expected),
    );
    it("test_placeholder_texts_default_is_list_of_three", () => {
      expect(defaultConstraints().placeholder_texts).toHaveLength(3);
      expect(
        defaultConstraints().placeholder_texts.every(
          (text) => typeof text === "string" && text.length > 0,
        ),
      ).toBe(true);
    });
  });
  // Reference: tests/test_constraints.py/TestChannelConstraintsCustom (all ten functions).
  describe("TestChannelConstraintsCustom", () => {
    it.each([
      ["test_custom_reply_timeout", "reply_timeout", 10],
      ["test_custom_send_rate_limit", "send_rate_limit", [5, 60]],
      ["test_custom_typing_keepalive_interval", "typing_keepalive_interval", 3],
      ["test_custom_timeout_strategy", "timeout_strategy", "placeholder"],
      [
        "test_custom_placeholder_texts",
        "placeholder_texts",
        ["Working...", "Hold on..."],
      ],
      ["test_custom_tool_hint_throttle", "tool_hint_throttle", 10],
      ["test_custom_show_tool_hints_false", "show_tool_hints", false],
      [
        "test_custom_tool_hint_template",
        "tool_hint_template",
        "Using {tool_name} now...",
      ],
      ["test_custom_show_thinking_true", "show_thinking", true],
    ] as const)("%s", (_name, key, expected) => {
      const display =
        key === "show_tool_hints"
          ? { showToolHints: false }
          : key === "show_thinking"
            ? { showThinking: true }
            : {};
      expect(
        constraintsFor(
          account({ [key]: expected } as Partial<ChannelConstraints>, display),
        )[key],
      ).toEqual(expected);
    });
    it("test_placeholder_texts_independent_across_instances", () => {
      const first = defaultConstraints(),
        second = defaultConstraints();
      first.placeholder_texts.push("extra");
      expect(second.placeholder_texts).not.toContain("extra");
    });
  });
  // Reference: tests/test_constraints.py/TestPlaceholderTextProperty (all four functions).
  describe("TestPlaceholderTextProperty", () => {
    it("test_returns_string_from_list", () => {
      const custom = {
        ...defaultConstraints(),
        placeholder_texts: ["A", "B", "C"],
      };
      for (let i = 0; i < 50; i++)
        expect(custom.placeholder_texts).toContain(placeholderText(custom));
    });
    it("test_single_item_always_returned", () =>
      expect(
        placeholderText({
          ...defaultConstraints(),
          placeholder_texts: ["Only one"],
        }),
      ).toBe("Only one"));
    it("test_empty_list_returns_fallback", () =>
      expect(
        placeholderText({ ...defaultConstraints(), placeholder_texts: [] }),
      ).toBe("…"));
    it("test_randomness_covers_multiple_entries", () => {
      const random = vi.spyOn(Math, "random"),
        custom = {
          ...defaultConstraints(),
          placeholder_texts: ["X", "Y", "Z"],
        };
      const seen = [0, 0.4, 0.99].map((value) => {
        random.mockReturnValue(value);
        return placeholderText(custom);
      });
      expect(seen).toEqual(["X", "Y", "Z"]);
    });
  });
  // Reference: tests/test_constraints.py/TestToolHintTemplate and TestToolHintMessage.
  describe("TestToolHintTemplate", () => {
    it.each([
      [
        "test_format_with_tool_name",
        "web_search",
        undefined,
        "Calling tool: web_search",
      ],
      [
        "test_format_custom_template",
        "calculator",
        "[{tool_name}] running...",
        "[calculator] running...",
      ],
      ["test_format_with_empty_tool_name", "", undefined, "Calling tool: "],
      [
        "test_format_with_special_characters",
        "file_io/read",
        undefined,
        "Calling tool: file_io/read",
      ],
    ] as const)("%s", (_name, tool_name, template, expected) =>
      expect(
        toolHintMessage(
          { tool_name },
          {
            ...defaultConstraints(),
            ...(template ? { tool_hint_template: template } : {}),
          },
        ),
      ).toBe(expected),
    );
  });
  describe("TestToolHintMessage", () => {
    it("test_prefers_metadata_tool_hint_text", () =>
      expect(
        toolHintMessage(
          {
            tool_name: "read_file",
            tool_hint_text: "🔧 正在调用工具：读取文件",
          },
          defaultConstraints(),
        ),
      ).toBe("🔧 正在调用工具：读取文件"));
    it("test_falls_back_to_constraints_template", () =>
      expect(toolHintMessage({ tool_name: "grep" }, defaultConstraints())).toBe(
        "Calling tool: grep",
      ));
    it("test_end_phase_uses_end_template", () =>
      expect(
        toolHintMessage({ tool_name: "grep" }, defaultConstraints(), "end"),
      ).toBe("grep done"));
  });
  // Reference: tests/test_constraints.py/TestRateLimiter (all seven functions).
  describe("TestRateLimiter", () => {
    it("test_allows_within_limit", async () => {
      const limiter = new RateLimiter(3, 10),
        started = performance.now();
      for (let i = 0; i < 3; i++) await limiter.acquire(signal());
      expect(performance.now() - started).toBe(0);
      expect(limiter.available).toBe(0);
    });
    it("test_blocks_when_limit_exceeded", async () => {
      const limiter = new RateLimiter(2, 0.2);
      await limiter.acquire(signal());
      await limiter.acquire(signal());
      let accepted = false;
      const pending = limiter.acquire(signal()).then(() => {
        accepted = true;
      });
      await vi.advanceTimersByTimeAsync(199);
      expect(accepted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await pending;
      expect(accepted).toBe(true);
    });
    it("test_window_expiry_frees_slots", async () => {
      const limiter = new RateLimiter(1, 0.1);
      await limiter.acquire(signal());
      await vi.advanceTimersByTimeAsync(150);
      await limiter.acquire(signal());
      expect(limiter.available).toBe(0);
    });
    it("test_available_property", async () => {
      const limiter = new RateLimiter(3, 10);
      expect(limiter.available).toBe(3);
      for (const expected of [2, 1, 0]) {
        await limiter.acquire(signal());
        expect(limiter.available).toBe(expected);
      }
    });
    it("test_available_recovers_after_window", async () => {
      const limiter = new RateLimiter(2, 0.1);
      await limiter.acquire(signal());
      await limiter.acquire(signal());
      expect(limiter.available).toBe(0);
      await vi.advanceTimersByTimeAsync(150);
      expect(limiter.available).toBe(2);
    });
    it("test_reset_clears_all_timestamps", async () => {
      const limiter = new RateLimiter(2, 10);
      await limiter.acquire(signal());
      await limiter.acquire(signal());
      expect(limiter.available).toBe(0);
      limiter.reset();
      expect(limiter.available).toBe(2);
    });
    it("test_concurrent_acquires_respect_limit", async () => {
      const limiter = new RateLimiter(2, 0.3),
        times: number[] = [];
      const calls = Array.from({ length: 4 }, () =>
        limiter.acquire(signal()).then(() => {
          times.push(performance.now());
        }),
      );
      await vi.advanceTimersByTimeAsync(299);
      expect(times).toEqual([0, 0]);
      await vi.advanceTimersByTimeAsync(1);
      await Promise.all(calls);
      expect(times).toEqual([0, 0, 300, 300]);
    });
  });
  // Reference: tests/test_constraints.py/TestReplyTimeoutGuard (all seven functions).
  describe("TestReplyTimeoutGuard", () => {
    it("test_fires_callback_at_80_percent", async () => {
      const callback = vi.fn(),
        guard = new ReplyTimeoutGuard(0.1, callback);
      guard.start();
      await vi.advanceTimersByTimeAsync(79);
      expect(callback).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(callback).toHaveBeenCalledTimes(1);
      expect(guard.fired).toBe(true);
    });
    it("test_cancel_prevents_firing", async () => {
      const callback = vi.fn(),
        guard = new ReplyTimeoutGuard(0.5, callback);
      guard.start();
      await vi.advanceTimersByTimeAsync(10);
      guard.cancel();
      await vi.advanceTimersByTimeAsync(500);
      expect(callback).not.toHaveBeenCalled();
      expect(guard.fired).toBe(false);
    });
    it("test_fired_property_false_initially", () =>
      expect(new ReplyTimeoutGuard(1, vi.fn()).fired).toBe(false));
    it.each([
      ["test_zero_timeout_does_not_start", 0],
      ["test_negative_timeout_does_not_start", -1],
    ] as const)("%s", async (_name, timeout) => {
      const callback = vi.fn(),
        guard = new ReplyTimeoutGuard(timeout, callback);
      guard.start();
      await vi.advanceTimersByTimeAsync(50);
      expect(callback).not.toHaveBeenCalled();
      expect(guard.fired).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    });
    it("test_cancel_is_idempotent", () => {
      const guard = new ReplyTimeoutGuard(1, vi.fn());
      guard.start();
      guard.cancel();
      guard.cancel();
      guard.cancel();
      expect(vi.getTimerCount()).toBe(0);
    });
    it("test_cancel_without_start", () => {
      new ReplyTimeoutGuard(1, vi.fn()).cancel();
      expect(vi.getTimerCount()).toBe(0);
    });
  });
  // Reference: tests/test_constraints.py/TestTypingKeepalive (all eight functions).
  describe("TestTypingKeepalive", () => {
    it("test_calls_send_typing_periodically", async () => {
      const send = vi.fn(async () => {}),
        typing = new TypingKeepalive(0.05, send);
      typing.start();
      await vi.advanceTimersByTimeAsync(180);
      typing.stop();
      expect(send).toHaveBeenCalledTimes(4);
    });
    it("test_stop_prevents_further_calls", async () => {
      const send = vi.fn(async () => {}),
        typing = new TypingKeepalive(0.05, send);
      typing.start();
      await vi.advanceTimersByTimeAsync(20);
      typing.stop();
      const count = send.mock.calls.length;
      await vi.advanceTimersByTimeAsync(150);
      expect(send).toHaveBeenCalledTimes(count);
    });
    it.each([
      ["test_zero_interval_does_not_start", 0],
      ["test_negative_interval_does_not_start", -1],
    ] as const)("%s", async (_name, interval) => {
      const send = vi.fn(async () => {}),
        typing = new TypingKeepalive(interval, send);
      typing.start();
      await vi.advanceTimersByTimeAsync(50);
      expect(send).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    });
    it("test_stop_is_idempotent", async () => {
      const typing = new TypingKeepalive(
        0.1,
        vi.fn(async () => {}),
      );
      typing.start();
      typing.stop();
      typing.stop();
      await Promise.resolve();
      expect(vi.getTimerCount()).toBe(0);
    });
    it("test_stop_without_start", () => {
      new TypingKeepalive(
        0.1,
        vi.fn(async () => {}),
      ).stop();
      expect(vi.getTimerCount()).toBe(0);
    });
    it("test_first_call_is_immediate", async () => {
      const send = vi.fn(async () => {}),
        typing = new TypingKeepalive(10, send);
      typing.start();
      expect(send).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(50);
      typing.stop();
      expect(send).toHaveBeenCalledTimes(1);
    });
    it("test_exception_in_send_typing_stops_loop", async () => {
      const send = vi.fn(async () => {
          if (send.mock.calls.length === 2) throw new Error("network");
        }),
        typing = new TypingKeepalive(0.03, send);
      typing.start();
      await vi.advanceTimersByTimeAsync(150);
      typing.stop();
      expect(send).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
    });
  });
  describe("Yomni lifecycle safeguards", () => {
    it("ignores malformed JSON field types without replacing valid platform defaults", () => {
      const parsed = constraintsFor(
        account({
          reply_timeout: "bad",
          send_rate_limit: [0, 0],
          placeholder_texts: "not-an-array",
        } as unknown as Partial<ChannelConstraints>),
      );
      expect(parsed).toMatchObject({
        reply_timeout: 10,
        send_rate_limit: [2, 5],
      });
      expect(parsed.placeholder_texts).toHaveLength(3);
    });
    it("localizes standard templates while retaining custom user text", () => {
      const zh = defaultConstraints("zh-CN");
      expect(toolHintMessage({ tool_name: "grep" }, zh)).toBe(
        "正在调用工具：grep",
      );
      expect(zh.thinking_template).toBe("思考：{content}");
      expect(
        constraintsFor(
          account({ tool_hint_template: "CUSTOM {tool_name}" }),
          "zh-CN",
        ).tool_hint_template,
      ).toBe("CUSTOM {tool_name}");
    });
    it("keeps special replacement sequences literal in tool names", () =>
      expect(toolHintMessage({ tool_name: "$&" }, defaultConstraints())).toBe(
        "Calling tool: $&",
      ));
    it("keeps platform defaults and account display choices separate", () => {
      expect(
        constraintsFor(account({}, { kind: "mqtt" })).send_rate_limit,
      ).toEqual([30, 60]);
      expect(
        constraintsFor(
          account({}, { kind: "telegram", fields: { show_typing: false } }),
        ).typing_keepalive_interval,
      ).toBe(0);
      expect(
        constraintsFor(
          account({ show_thinking: true, show_tool_hints: false }),
        ),
      ).toMatchObject({ show_thinking: false, show_tool_hints: true });
    });
    it("cancels queued acquires immediately without consuming or poisoning slots", async () => {
      const limiter = new RateLimiter(1, 1);
      await limiter.acquire(signal());
      const active = new AbortController(),
        queued = new AbortController(),
        rejected = vi.fn();
      const first = limiter.acquire(active.signal).catch(() => {});
      const second = limiter.acquire(queued.signal).catch(rejected);
      queued.abort();
      await vi.advanceTimersByTimeAsync(0);
      expect(rejected).toHaveBeenCalledTimes(1);
      active.abort();
      await first;
      await second;
      expect(limiter.available).toBe(0);
      const next = limiter.acquire(signal());
      await vi.advanceTimersByTimeAsync(1000);
      await next;
      expect(limiter.available).toBe(0);
    });
    it("wall clock changes never free a monotonic rate slot", async () => {
      const limiter = new RateLimiter(1, 1);
      await limiter.acquire(signal());
      vi.setSystemTime(Date.now() + 86400000);
      expect(limiter.available).toBe(0);
    });
    it("contains synchronous timeout callback errors", async () => {
      const guard = new ReplyTimeoutGuard(0.1, () => {
        throw new Error("callback");
      });
      guard.start();
      await vi.advanceTimersByTimeAsync(80);
      expect(guard.fired).toBe(true);
    });
    it("restarting a typing loop cannot revive its previous pending tick", async () => {
      let finish!: () => void;
      const send = vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              finish = resolve;
            }),
        )
        .mockResolvedValue(undefined);
      const typing = new TypingKeepalive(0.05, send);
      typing.start();
      typing.stop();
      typing.start();
      finish();
      await vi.advanceTimersByTimeAsync(50);
      expect(send).toHaveBeenCalledTimes(3);
      typing.stop();
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
