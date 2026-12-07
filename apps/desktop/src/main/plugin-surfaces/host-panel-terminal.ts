import type {
  PluginTerminalPort,
  TerminalOutputEvent,
  TerminalExitEvent,
} from "@yomni/contracts";

/** Owns the stream subscription and PTY lifetime independently of DOM mounts. */
export class HostPanelTerminal {
  private stop: (() => void) | undefined;
  private closed = false;
  private send?: (event: { output: TerminalOutputEvent } | { exit: TerminalExitEvent }) => void;
  private pending: TerminalOutputEvent[] = [];
  private pendingChars = 0;
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  constructor(
    private readonly port: PluginTerminalPort,
    private readonly release: () => void = () => port.close?.(),
    private readonly terminalId?: string,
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
  ) {
    if (this.closed) throw new Error("Terminal panel closed");
    const snapshot = this.port.snapshot();
    // The new reader already has everything in the replay snapshot.
    this.takePending();
    this.send = send;
    if (!this.stop)
      this.stop = this.port.subscribe(
        (output) => {
          if (this.closed) return;
          if (!this.flushTimer) {
            // The first paint after an idle period should not wait for a batch.
            if (this.canDeliver()) this.send?.({ output });
            this.flushTimer = setTimeout(() => this.flush(), 8);
            return;
          }
          this.pending.push(output);
          this.pendingChars += output.data.length;
          if (this.pendingChars >= 32_768 || this.pending.length >= 128) this.flush();
        },
        (exit) => {
          this.flush();
          if (this.canDeliver()) this.send?.({ exit });
        },
      );
    return snapshot;
  }
  private canDeliver() {
    if (this.closed) return false;
    try {
      this.port.snapshot();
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
      if (first) this.send?.({ output: { ...first, data: fragments.join("") } });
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
  close() {
    if (this.closed) return;
    this.closed = true;
    this.takePending();
    this.stop?.();
    this.stop = undefined;
    this.release();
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
    const close = () => {
      if (released) return;
      released = true;
      if (--group.references === 0) {
        this.groups.delete(key);
        for (const port of group.ports) port.close?.();
        group.ports.clear();
      }
    };
    return {
      close,
      bind: (port: PluginTerminalPort) => {
        if (released) throw new Error("Terminal panel closed");
        const snapshot = port.snapshot();
        group.ports.add(port);
        return new HostPanelTerminal(port, close, snapshot.id);
      },
    };
  }
}
