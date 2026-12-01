import type {
  PluginTerminalPort,
  TerminalOutputEvent,
  TerminalExitEvent,
} from "@yomni/contracts";

/** Owns the stream subscription and PTY lifetime independently of DOM mounts. */
export class HostPanelTerminal {
  private stop: (() => void) | undefined;
  private closed = false;
  constructor(
    private readonly port: PluginTerminalPort,
    private readonly release: () => void = () => port.close?.(),
    private readonly terminalId?: string,
  ) {}
  resourceIds() {
    if (!this.closed && this.port.processId && this.terminalId)
      return { processId: this.port.processId, terminalId: this.terminalId };
  }
  attach(
    send: (
      event: { output: TerminalOutputEvent } | { exit: TerminalExitEvent },
    ) => void,
  ) {
    if (this.closed) throw new Error("Terminal panel closed");
    const snapshot = this.port.snapshot();
    if (!this.stop)
      this.stop = this.port.subscribe(
        (output) => {
          if (this.closed) return;
          try {
            this.port.snapshot();
          } catch {
            return;
          }
          send({ output });
        },
        (exit) => {
          if (this.closed) return;
          try {
            this.port.snapshot();
          } catch {
            return;
          }
          send({ exit });
        },
      );
    return snapshot;
  }
  close() {
    if (this.closed) return;
    this.closed = true;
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
