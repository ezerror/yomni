import { Terminal } from "@xterm/headless";
import { SerializeAddon } from "@xterm/addon-serialize";
import type { TerminalReplayFrame } from "@yomni/contracts";

import { maxFrameChars, snapshotBuffers, snapshotCursor } from "./pty-snapshot";

const csi = "\x1b[";
const highWater = 512 * 1024;
const lowWater = 128 * 1024;

/** Only a retained worker needs to answer queries without a renderer. Keep
 * emulator input, geometry changes and snapshots in the same xterm FIFO. */
export class PtyScreen {
  private readonly terminal: Terminal;
  private readonly serializer = new SerializeAddon();
  private forwarding = false;
  private queued = 0;
  private held = false;
  private hidden = false;
  private mouseEncoding: 1006 | 1016 | undefined;
  private region: [number, number] | undefined;
  private directory = "";
  private savedCursor: [number, number] | undefined;
  private disposed = false;
  private size: { cols: number; rows: number };

  constructor(
    cols: number,
    rows: number,
    reply: (data: string) => void,
    private readonly pressure: (held: boolean) => void,
  ) {
    this.size = { cols, rows };
    const term = (this.terminal = new Terminal({
      cols,
      rows,
      allowProposedApi: true,
      scrollback: 2000,
      // Keep the grid in sync with the ConPTY view. A resize need not send
      // a repaint, even when the line at the cursor changed width.
      ...(process.platform === "win32"
        ? { windowsPty: { backend: "conpty" as const }, reflowCursorLine: true }
        : {}),
      logLevel: "off",
    }));
    // The addon's types refer to the browser Terminal. It serializes the same
    // xterm core exposed by the headless implementation, without a DOM.
    this.serializer.activate(
      term as unknown as Parameters<SerializeAddon["activate"]>[0],
    );
    term.onData((data) => {
      if (this.forwarding && !this.disposed) reply(data);
    });
    term.parser.registerOscHandler(7, (value) => {
      if (value.length <= 8192 && !/[\x00-\x1f\x7f-\x9f]/.test(value))
        this.directory = "\x1b]7;" + value + "\x07";
      return false;
    });
    const save = () => {
      const buffer = term.buffer.active;
      this.savedCursor = [buffer.cursorY + 1, buffer.cursorX + 1];
      return false;
    };
    term.parser.registerEscHandler({ final: "7" }, save);
    term.parser.registerCsiHandler({ final: "s" }, save);
    for (const final of ["h", "l"]) {
      term.parser.registerCsiHandler({ prefix: "?", final }, (params) => {
        if (params.includes(25)) this.hidden = final === "l";
        if (final === "h" && params.includes(1048)) save();
        // Mouse tracking and coordinate encoding are independent. xterm
        // applies DECSET parameters in order and either reset clears both.
        for (const mode of params) {
          if (mode === 1006 || mode === 1016)
            this.mouseEncoding = final === "h" ? mode : undefined;
        }
        return false;
      });
    }
    term.parser.registerCsiHandler({ final: "r" }, (params) => {
      const first = Number(params[0]) || 1;
      const last = Number(params[1]) || term.rows;
      if (first >= 1 && first < last && last <= term.rows)
        this.region =
          first === 1 && last === term.rows ? undefined : [first, last];
      return false;
    });
    const resetCursor = () => {
      this.hidden = false;
      this.region = this.savedCursor = undefined;
      return false;
    };
    // DECSTR resets the active cursor and margins but leaves mouse encoding intact.
    term.parser.registerCsiHandler(
      { intermediates: "!", final: "p" },
      resetCursor,
    );
    term.parser.registerEscHandler({ final: "c" }, () => {
      this.mouseEncoding = undefined;
      return resetCursor();
    });
  }

  write(data: string, offline: boolean) {
    if (!data || this.disposed) return;
    this.queued += data.length;
    if (!this.held && this.queued >= highWater) {
      this.held = true;
      this.pressure(true);
    }
    if (offline)
      this.terminal.write("", () => {
        this.forwarding = true;
      });
    this.terminal.write(data, () => {
      this.forwarding = false;
      this.queued -= data.length;
      if (this.held && this.queued <= lowWater && !this.disposed) {
        this.held = false;
        this.pressure(false);
      }
    });
  }

  resize(cols: number, rows: number) {
    if (this.disposed || (cols === this.size.cols && rows === this.size.rows))
      return;
    this.size = { cols, rows };
    this.terminal.write("", () => {
      if (this.disposed) return;
      this.region = undefined;
      this.terminal.resize(cols, rows);
    });
  }

  clear() {
    this.terminal.write("", () => {
      if (!this.disposed) this.terminal.clear();
    });
  }

  private state() {
    const term = this.terminal;
    let tail = this.directory;
    if (this.hidden) tail += csi + "?25l";
    if (this.mouseEncoding) tail += csi + "?" + this.mouseEncoding + "h";
    return tail + snapshotCursor(term, this.savedCursor, this.region);
  }

  snapshot(cursor: number): Promise<TerminalReplayFrame | undefined> {
    if (this.disposed) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      this.terminal.write("", () => {
        if (this.disposed) return resolve(undefined);
        try {
          const tail = this.state();
          let data =
            snapshotBuffers(this.terminal, this.serializer.serialize()) + tail;
          if (data.length > maxFrameChars)
            data =
              snapshotBuffers(
                this.terminal,
                this.serializer.serialize({ scrollback: 0 }),
              ) + tail;
          resolve(
            data.length <= maxFrameChars
              ? {
                  data,
                  cursor,
                  cols: this.terminal.cols,
                  rows: this.terminal.rows,
                }
              : undefined,
          );
        } catch {
          // A broken frame must not prevent reconnection to the raw PTY.
          resolve(undefined);
        }
      });
    });
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.serializer.dispose();
    this.terminal.dispose();
    if (this.held) this.pressure(false);
  }
}
