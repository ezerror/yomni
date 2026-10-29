/**
 * Adapted from octop-gateway 1.0.0 constraints.py.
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
import type { ChannelAccount, ChannelKind } from "./types";

export interface ChannelConstraints {
  reply_timeout: number;
  send_rate_limit: [number, number] | null;
  typing_keepalive_interval: number;
  timeout_strategy: "none" | "placeholder";
  placeholder_texts: string[];
  tool_hint_throttle: number;
  show_tool_hints: boolean;
  tool_hint_template: string;
  tool_end_template: string;
  show_thinking: boolean;
  thinking_template: string;
}
export function defaultConstraints(locale = "en"): ChannelConstraints {
  const zh = locale.startsWith("zh");
  return {
    reply_timeout: 0,
    send_rate_limit: null,
    typing_keepalive_interval: 0,
    timeout_strategy: "none",
    placeholder_texts: zh
      ? ["思考中…", "正在处理…", "请稍候…"]
      : ["Thinking…", "Working…", "One moment…"],
    tool_hint_throttle: 6,
    show_tool_hints: true,
    tool_hint_template: zh
      ? "正在调用工具：{tool_name}"
      : "Calling tool: {tool_name}",
    tool_end_template: zh ? "{tool_name} 已完成" : "{tool_name} done",
    show_thinking: false,
    thinking_template: zh ? "思考：{content}" : "Thinking: {content}",
  };
}
export function constraintsFor(
  account: ChannelAccount,
  locale = "en",
): ChannelConstraints {
  const platforms: Partial<Record<ChannelKind, Partial<ChannelConstraints>>> = {
    wecom: {
      reply_timeout: 10,
      timeout_strategy: "placeholder",
      send_rate_limit: [2, 5],
    },
    weixin: {
      reply_timeout: 5,
      timeout_strategy: "placeholder",
      send_rate_limit: [5, 60],
      typing_keepalive_interval: 5,
    },
    qq: { send_rate_limit: [20, 60], typing_keepalive_interval: 5 },
    telegram: {
      send_rate_limit: [20, 60],
      typing_keepalive_interval: account.fields.show_typing === false ? 0 : 4,
    },
    discord: { typing_keepalive_interval: 8 },
    yuanbao: { send_rate_limit: [2, 5], typing_keepalive_interval: 2 },
    xiaoyi: { send_rate_limit: [20, 60] },
    mqtt: { send_rate_limit: [30, 60] },
  };
  const result = { ...defaultConstraints(locale), ...platforms[account.kind] };
  const raw = account.fields.constraints;
  const custom =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  for (const key of [
    "reply_timeout",
    "typing_keepalive_interval",
    "tool_hint_throttle",
  ] as const)
    if (typeof custom[key] === "number" && Number.isFinite(custom[key]))
      result[key] = custom[key];
  for (const key of [
    "tool_hint_template",
    "tool_end_template",
    "thinking_template",
  ] as const)
    if (typeof custom[key] === "string") result[key] = custom[key];
  for (const key of ["show_thinking", "show_tool_hints"] as const)
    if (typeof custom[key] === "boolean") result[key] = custom[key];
  if (
    custom.timeout_strategy === "none" ||
    custom.timeout_strategy === "placeholder"
  )
    result.timeout_strategy = custom.timeout_strategy;
  if (
    Array.isArray(custom.placeholder_texts) &&
    custom.placeholder_texts.every((value) => typeof value === "string")
  )
    result.placeholder_texts = [...custom.placeholder_texts];
  const rate = custom.send_rate_limit;
  if (rate === null) result.send_rate_limit = null;
  else if (
    Array.isArray(rate) &&
    rate.length === 2 &&
    Number.isInteger(rate[0]) &&
    rate[0] > 0 &&
    typeof rate[1] === "number" &&
    Number.isFinite(rate[1]) &&
    rate[1] > 0
  )
    result.send_rate_limit = [rate[0], rate[1]];
  if (typeof account.showToolHints === "boolean")
    result.show_tool_hints = account.showToolHints;
  if (typeof account.showThinking === "boolean")
    result.show_thinking = account.showThinking;
  return result;
}
export function placeholderText(constraints: ChannelConstraints): string {
  const values = constraints.placeholder_texts;
  return values.length
    ? values[Math.floor(Math.random() * values.length)]!
    : "…";
}
export function toolHintMessage(
  metadata: { tool_name?: string; tool_hint_text?: string },
  constraints: ChannelConstraints,
  phase: "start" | "end" = "start",
): string {
  if (metadata.tool_hint_text?.trim()) return metadata.tool_hint_text;
  return (
    phase === "end"
      ? constraints.tool_end_template
      : constraints.tool_hint_template
  ).replaceAll("{tool_name}", () => metadata.tool_name ?? "tool");
}

function wait(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    };
    const abort = () => {
      cleanup();
      reject(
        signal ? signal.reason : new DOMException("Aborted", "AbortError"),
      );
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, milliseconds);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
}
export class RateLimiter {
  private timestamps: number[] = [];
  private tail: Promise<void> = Promise.resolve();
  constructor(
    readonly maxCalls: number,
    readonly windowSeconds: number,
  ) {}
  private evict(): void {
    const now = performance.now();
    this.timestamps = this.timestamps.filter(
      (time) => now - time < this.windowSeconds * 1000,
    );
  }
  get available(): number {
    this.evict();
    return Math.max(0, this.maxCalls - this.timestamps.length);
  }
  reset(): void {
    this.timestamps = [];
  }
  acquire(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    const task = this.tail
      .catch(() => {})
      .then(async () => {
        signal?.throwIfAborted();
        this.evict();
        while (this.timestamps.length >= this.maxCalls) {
          await wait(
            Math.max(
              1,
              this.windowSeconds * 1000 -
                (performance.now() - this.timestamps[0]!),
            ),
            signal,
          );
          this.evict();
        }
        signal?.throwIfAborted();
        this.timestamps.push(performance.now());
      });
    this.tail = task;
    if (!signal) return task;
    // A caller queued behind another waiter must observe revocation immediately.
    return new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      task.then(
        () => {
          signal.removeEventListener("abort", abort);
          resolve();
        },
        (error) => {
          signal.removeEventListener("abort", abort);
          reject(error);
        },
      );
    });
  }
}
export class ReplyTimeoutGuard {
  private timer?: ReturnType<typeof setTimeout>;
  fired = false;
  constructor(
    readonly timeout: number,
    readonly onTimeout: () => Promise<void> | void,
  ) {}
  start(): void {
    this.cancel();
    this.fired = false;
    if (!(this.timeout > 0) || !Number.isFinite(this.timeout)) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.fired = true;
      void Promise.resolve()
        .then(() => this.onTimeout())
        .catch(() => {});
    }, this.timeout * 800);
  }
  cancel(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
export class TypingKeepalive {
  private timer?: ReturnType<typeof setTimeout>;
  private generation = 0;
  private stopped = true;
  constructor(
    readonly interval: number,
    readonly sendTyping: () => Promise<void>,
  ) {}
  start(): void {
    this.stop();
    if (!(this.interval > 0) || !Number.isFinite(this.interval)) return;
    this.stopped = false;
    void this.tick(this.generation);
  }
  private async tick(generation: number): Promise<void> {
    if (this.stopped || generation !== this.generation) return;
    try {
      await this.sendTyping();
    } catch {
      if (generation === this.generation) this.stop();
      return;
    }
    if (!this.stopped && generation === this.generation)
      this.timer = setTimeout(
        () => void this.tick(generation),
        this.interval * 1000,
      );
  }
  stop(): void {
    this.stopped = true;
    this.generation++;
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
