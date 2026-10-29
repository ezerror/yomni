// Adapted from MIT Octop gateway 1.0.0 qq/stream.py, Copyright (c) 2026 Octop.
import { setTimeout as delay } from "node:timers/promises";
import { reconcileStreamText } from "./qq-markdown";
export interface QqStreamFrame {
  text: string;
  state: 1 | 10;
  sequence: number;
  index: number;
  streamId?: string;
}
let sequence = 0;
export function nextStreamSequence(): number {
  return (sequence = (sequence + 1) % 65536);
}

export class QqStreamSession {
  readonly sequence = nextStreamSequence();
  index = 0;
  accepted = "";
  pending: string | undefined;
  streamId?: string;
  failed = false;
  closing = false;
  sent = 0;
  private inFlight?: string;
  private task?: Promise<void>;
  private lastSent = 0;
  private revision = 0;
  constructor(
    private readonly sendFrame: (
      frame: QqStreamFrame,
    ) => Promise<string | undefined>,
    private readonly signal: AbortSignal,
    private readonly throttle = 150,
  ) {}
  reset(): void {
    this.revision++;
    this.pending = undefined;
    this.accepted = "";
    this.inFlight = undefined;
  }
  cancel(): void {
    this.reset();
    this.closing = true;
  }
  offer(text: string): void {
    if (this.failed || this.closing || this.signal.aborted) return;
    this.pending = reconcileStreamText(
      this.pending ?? this.inFlight ?? this.accepted,
      text,
    );
    this.task ??= Promise.resolve()
      .then(async () => {
        while (
          this.pending !== undefined &&
          !this.failed &&
          !this.closing &&
          !this.signal.aborted
        ) {
          const wait = this.throttle - (Date.now() - this.lastSent);
          if (wait > 0) await delay(wait, undefined, { signal: this.signal });
          if (this.closing || this.signal.aborted || this.pending === undefined)
            break;
          const next = this.pending;
          this.pending = undefined;
          await this.emit(next, 1);
        }
      })
      .catch(() => {
        this.failed = true;
      })
      .finally(() => {
        this.task = undefined;
      });
  }
  async finish(text: string, discardPending = false): Promise<void> {
    if (discardPending) {
      this.closing = true;
      this.pending = undefined;
    }
    await this.task;
    this.closing = true;
    this.pending = undefined;
    if (!this.sent || this.signal.aborted) return;
    const value = reconcileStreamText(this.accepted, text || this.accepted);
    for (let attempt = 0; attempt < 3; attempt++) {
      if (await this.emit(value, 10)) return;
      if (attempt < 2)
        await delay(400 * (attempt + 1), undefined, { signal: this.signal });
    }
  }
  private async emit(text: string, state: 1 | 10): Promise<boolean> {
    const revision = this.revision;
    this.inFlight = text;
    try {
      const id = await this.sendFrame({
        text,
        state,
        sequence: this.sequence,
        index: this.index,
        streamId: this.streamId,
      });
      this.streamId ||= id;
      this.index++;
      this.sent++;
      if (revision === this.revision) this.accepted = text;
      this.lastSent = Date.now();
      return true;
    } catch {
      this.failed = true;
      return false;
    } finally {
      this.inFlight = undefined;
    }
  }
}
