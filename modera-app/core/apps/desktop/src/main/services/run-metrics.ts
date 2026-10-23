import type { RunMetrics, TokenUsage } from "@modera/contracts";

/** A display estimate, never a tokenizer or billing counter. */
export function estimateTokens(text: string): number {
  const ascii = text.match(/[\x00-\x7f]/g)?.length ?? 0;
  return Math.ceil(ascii / 4 + [...text].length - ascii);
}

export class RunMetricsTracker {
  private readonly startedAt = performance.now();
  private thinkingStart: number | undefined;
  private thinkingEnd: number | undefined;
  private output = "";
  private thinking = "";
  private usage: TokenUsage | undefined;
  private context: RunMetrics["context"];
  private roundOutput = "";
  private firstTextAt: string | undefined;
  setContext(context: NonNullable<RunMetrics["context"]>, start = false): void {
    this.context = context;
    if (start) this.roundOutput = "";
  }
  resetThinking(): void {
    this.thinking = "";
    this.thinkingStart = undefined;
    this.thinkingEnd = undefined;
  }

  constructor(
    private readonly model: string,
    private readonly input: string,
  ) {}

  addText(text: string): void {
    if (text && !this.firstTextAt) this.firstTextAt = new Date(Date.now()).toISOString();
    this.roundOutput += text;
    this.output += text;
    if (this.thinkingStart !== undefined && this.thinkingEnd === undefined)
      this.thinkingEnd = performance.now();
  }

  addThinking(text: string): void {
    this.roundOutput += text;
    this.thinkingStart ??= performance.now();
    this.thinking += text;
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
                this.context.usage?.outputTokens ??
                estimateTokens(this.roundOutput),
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
      thinkingTokens:
        this.usage?.reasoningTokens ?? estimateTokens(this.thinking),
      thinkingTokensEstimated: this.usage?.reasoningTokens === undefined,
      usage: this.usage ?? {
        inputTokens: estimateTokens(this.input),
        outputTokens: estimateTokens(this.output + this.thinking),
      },
      usageSource: this.usage ? "provider" : "estimate",
    };
  }
}
