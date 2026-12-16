import type {
  PluginTerminalPort,
  TerminalOutputEvent,
  TerminalExitEvent,
} from "@yomni/contracts";

const highWatermark = 256 * 1024;
const lowWatermark = 32 * 1024;

type StartupStage = "attached" | "attached-hidden" | "buffered" | "output" | "parsed";
type ObserveStartup = (stage: StartupStage, durationMs: number) => void;

/** Owns the stream subscription and PTY lifetime independently of DOM mounts. */
export class HostPanelTerminal {
  private stop: (() => void) | undefined;
  private closed = false;
  private send?: (event: { output: TerminalOutputEvent } | { exit: TerminalExitEvent }) => void;
  private pending: TerminalOutputEvent[] = [];
  private pendingChars = 0;
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private active = true;
  private flowControl = false;
  private sent = 0;
  private parsed = 0;
  private catchUp = false;
  private releasePause: (() => void) | undefined;
  private deferredExit: TerminalExitEvent | undefined;
  private attachedAt = 0;
  private firstOutput = false;
  private firstParsed = false;
  private firstBuffered = false;
  private initialCursor = 0;
  private mark(stage: StartupStage) {
    this.observe?.(stage, Math.round(performance.now() - this.attachedAt));
  }
  private markOutput() {
    if (this.firstOutput || this.sent <= this.initialCursor) return;
    this.firstOutput = true;
    this.mark("output");
  }
  constructor(
    private readonly port: PluginTerminalPort,
    private readonly release: (viewOnly?: boolean) => void = (viewOnly) =>
      viewOnly ? port.close?.({ viewOnly: true }) : port.close?.(),
    private readonly terminalId?: string,
    private readonly observe?: ObserveStartup,
  ) {}
  resourceIds() {
    if (!this.closed && this.port.processId && this.terminalId)
      return { processId: this.port.processId, terminalId: this.terminalId };
  }
  write(id: string, data: string) {
    if (this.closed || id !== this.terminalId) throw new Error("Terminal panel closed");
    this.port.write(data);
  }
  attach(
    send: (
      event: { output: TerminalOutputEvent } | { exit: TerminalExitEvent },
    ) => void,
    flowControl = false,
    active = true,
  ) {
    if (this.closed) throw new Error("Terminal panel closed");
    const snapshot = this.port.snapshot();
    // The new reader already has everything in the replay snapshot.
    this.takePending();
    this.releaseProducer();
    this.flowControl = flowControl;
    this.active = active;
    this.sent = snapshot.nextCursor;
    this.parsed = snapshot.baseOffset;
    this.initialCursor = snapshot.baseOffset;
    this.attachedAt = performance.now();
    this.firstOutput = this.firstParsed = this.firstBuffered = false;
    this.mark(active ? "attached" : "attached-hidden");
    this.markOutput();
    this.catchUp = false;
    this.deferredExit = undefined;
    this.send = send;
    if (!this.stop)
      this.stop = this.port.subscribe(
        (output) => {
          if (this.closed) return;
          if (this.flowControl && (!this.active || this.catchUp || this.sent - this.parsed >= highWatermark)) {
            if (!this.firstOutput && !this.firstBuffered && !this.active) {
              this.firstBuffered = true;
              this.mark("buffered");
            }
            this.catchUp = true;
            return;
          }
          if (!this.flushTimer) {
            // The first paint after an idle period should not wait for a batch.
            if (this.canDeliver()) this.deliver(output);
            this.flushTimer = setTimeout(() => this.flush(), 8);
            return;
          }
          this.pending.push(output);
          this.pendingChars += output.data.length;
          if (this.pendingChars >= 32_768 || this.pending.length >= 128) this.flush();
        },
        (exit) => {
          this.flush();
          this.releaseProducer();
          if (this.flowControl && (!this.active || this.catchUp)) this.deferredExit = exit;
          else if (this.canDeliver()) this.send?.({ exit });
        },
      );
    this.updateProducer();
    return snapshot;
  }
  setActive(active: boolean) {
    if (this.closed || this.active === active) return;
    this.active = active;
    if (!this.flowControl) return;
    if (!active) {
      if (this.takePending().length) this.catchUp = true;
      this.releaseProducer();
    } else if (this.sent - this.parsed <= lowWatermark) {
      this.replayBacklog();
    } else {
      this.updateProducer();
    }
  }
  acknowledge(id: string, cursor: number) {
    if (!this.flowControl || id !== this.terminalId || cursor > this.sent || !this.canDeliver()) return;
    this.parsed = Math.max(this.parsed, cursor);
    if (this.firstOutput && !this.firstParsed && cursor > this.initialCursor) {
      this.firstParsed = true;
      this.mark("parsed");
    }
    if (this.active && this.sent - this.parsed <= lowWatermark) {
      this.replayBacklog();
      this.updateProducer();
    }
  }
  private deliver(output: TerminalOutputEvent) {
    if (output.replayCursor !== undefined) this.sent = output.replayCursor;
    else if (output.offset !== undefined) this.sent = Math.max(this.sent, output.offset + output.data.length);
    this.send?.({ output });
    this.markOutput();
    this.updateProducer();
  }
  private replayBacklog() {
    if (!this.catchUp && !this.deferredExit) return;
    let snapshot;
    try { snapshot = this.port.snapshot(); }
    catch { return; }
    this.catchUp = false;
    if (this.sent < snapshot.baseOffset) {
      this.deliver({ id: snapshot.id, data: snapshot.raw, replayCursor: snapshot.nextCursor });
    } else if (this.sent < snapshot.nextCursor) {
      const data = snapshot.raw.slice(snapshot.raw.length - (snapshot.nextCursor - this.sent));
      this.deliver({ id: snapshot.id, data, offset: this.sent, midEscape: true });
    }
    if (this.deferredExit) {
      const exit = this.deferredExit;
      this.deferredExit = undefined;
      this.send?.({ exit });
    }
  }
  private updateProducer() {
    if (!this.flowControl || !this.active) return;
    const backlog = this.sent - this.parsed + this.pendingChars;
    if (backlog <= lowWatermark) this.releaseProducer();
    else if (backlog >= highWatermark && !this.releasePause) {
      try { this.releasePause = this.port.pauseOutput?.(); }
      catch { /* A revoked or exited resource owns its teardown. */ }
    }
  }
  private releaseProducer() {
    const release = this.releasePause;
    this.releasePause = undefined;
    release?.();
  }
  private canDeliver() {
    if (this.closed) return false;
    try {
      if (this.port.assertAvailable) this.port.assertAvailable();
      else this.port.snapshot();
      return true;
    } catch {
      return false;
    }
  }
  private takePending() {
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    this.pendingChars = 0;
    const events = this.pending;
    this.pending = [];
    return events;
  }
  private flush() {
    const events = this.takePending();
    if (!events.length || !this.canDeliver()) return;
    let first: TerminalOutputEvent | undefined;
    let length = 0;
    let fragments: string[] = [];
    const sendGroup = () => {
      if (first) this.deliver({ ...first, data: fragments.join("") });
    };
    for (const event of events) {
      if (first?.id !== event.id || first.offset === undefined || event.offset !== first.offset + length) {
        sendGroup();
        first = event;
        length = 0;
        fragments = [];
      }
      fragments.push(event.data);
      length += event.data.length;
    }
    sendGroup();
  }
  close(viewOnly = false) {
    if (this.closed) return;
    this.closed = true;
    this.takePending();
    this.releaseProducer();
    this.stop?.();
    this.stop = undefined;
    this.release(viewOnly);
  }
}

/** Reserve before async render: an abandoned mount cannot kill its replacement's PTY. */
export class HostPanelTerminals {
  private groups = new Map<
    string,
    { references: number; ports: Set<PluginTerminalPort> }
  >();
  reserve(key: string) {
    const group = this.groups.get(key) ?? {
      references: 0,
      ports: new Set<PluginTerminalPort>(),
    };
    this.groups.set(key, group);
    group.references++;
    let released = false;
    const close = (viewOnly = false) => {
      if (released) return;
      released = true;
      if (--group.references === 0) {
        this.groups.delete(key);
        for (const port of group.ports) {
          if (viewOnly) port.close?.({ viewOnly: true });
          else port.close?.();
        }
        group.ports.clear();
      }
    };
    return {
      close,
      bind: (port: PluginTerminalPort, observe?: ObserveStartup) => {
        if (released) throw new Error("Terminal panel closed");
        const snapshot = port.snapshot();
        group.ports.add(port);
        return new HostPanelTerminal(port, close, snapshot.id, observe);
      },
    };
  }
}
