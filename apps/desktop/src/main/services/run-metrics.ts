import type { RunMetrics, TokenUsage } from "@anypal/contracts";

/** A display estimate, never a tokenizer or billing counter. */
export function estimateTokens(text: string): number {
  const counter = new TokenEstimate();
  counter.add(text);
  return counter.tokens;
}

/** Quarter-token units avoid rounding each delta, including split UTF-16 pairs. */
class TokenEstimate {
  units = 0;
  startsLow = false;
  endsHigh = false;
  private empty = true;
  get tokens() {
    return Math.ceil(this.units / 4);
  }
  add(text: string) {
    if (!text) return;
    const first = text.charCodeAt(0);
    if (this.empty) this.startsLow = first >= 0xdc00 && first <= 0xdfff;
    let i = this.endsHigh && first >= 0xdc00 && first <= 0xdfff ? 1 : 0;
    for (; i < text.length; i++) {
      const code = text.charCodeAt(i);
      this.units += code <= 0x7f ? 1 : 4;
      if (
        code >= 0xd800 &&
        code <= 0xdbff &&
        text.charCodeAt(i + 1) >= 0xdc00 &&
        text.charCodeAt(i + 1) <= 0xdfff
      )
        i++;
    }
    const last = text.charCodeAt(text.length - 1);
    this.endsHigh = last >= 0xd800 && last <= 0xdbff;
    this.empty = false;
  }
}

export class RunMetricsTracker {
  private readonly startedAt = performance.now();
  private thinkingStart: number | undefined;
  private thinkingEnd: number | undefined;
  private output = new TokenEstimate();
  private thinking = new TokenEstimate();
  private usage: TokenUsage | undefined;
  private context: RunMetrics["context"];
  private roundOutput = new TokenEstimate();
  private readonly inputTokens: number;
  private firstTextAt: string | undefined;
  setContext(context: NonNullable<RunMetrics["context"]>, start = false): void {
    this.context = context;
    if (start) this.roundOutput = new TokenEstimate();
  }
  resetThinking(): void {
    this.thinking = new TokenEstimate();
    this.thinkingStart = undefined;
    this.thinkingEnd = undefined;
  }

  constructor(
    private readonly model: string,
    input: string,
  ) {
    this.inputTokens = estimateTokens(input);
  }

  addText(text: string): void {
    if (text && !this.firstTextAt)
      this.firstTextAt = new Date(Date.now()).toISOString();
    this.roundOutput.add(text);
    this.output.add(text);
    if (this.thinkingStart !== undefined && this.thinkingEnd === undefined)
      this.thinkingEnd = performance.now();
  }

  addThinking(text: string): void {
    this.roundOutput.add(text);
    this.thinkingStart ??= performance.now();
    this.thinking.add(text);
  }

  setUsage(usage: TokenUsage | undefined): void {
    this.usage = usage;
  }

  snapshot(): RunMetrics {
    const now = performance.now();
    return {
      ...(this.context
        ? {
            context: {
              ...this.context,
              outputTokens:
                this.context.usage?.outputTokens ?? this.roundOutput.tokens,
            },
          }
        : {}),
      model: this.model,
      ...(this.firstTextAt ? { firstTextAt: this.firstTextAt } : {}),
      durationMs: Math.max(0, now - this.startedAt),
      thinkingDurationMs:
        this.thinkingStart === undefined
          ? 0
          : (this.thinkingEnd ?? now) - this.thinkingStart,
      thinkingTokens: this.usage?.reasoningTokens ?? this.thinking.tokens,
      thinkingTokensEstimated: this.usage?.reasoningTokens === undefined,
      usage: this.usage ?? {
        inputTokens: this.inputTokens,
        outputTokens: Math.ceil(
          (this.output.units +
            this.thinking.units -
            (this.output.endsHigh && this.thinking.startsLow ? 4 : 0)) /
            4,
        ),
      },
      usageSource: this.usage ? "provider" : "estimate",
    };
  }
}
