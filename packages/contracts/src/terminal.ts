export interface TerminalCreateOptions {
  cols: number;
  rows: number;
}
export interface TerminalSessionInfo {
  id: string;
  shell: string;
  cwd: string;
}
export interface TerminalOutputEvent {
  id: string;
  data: string;
  /** Absolute character offset for reconnect/replay deduplication. */
  offset?: number;
  /** The chunk begins within an incomplete terminal escape sequence. */
  midEscape?: true;
  /** A bounded replacement snapshot after the renderer fell behind retained history. */
  replayCursor?: number;
}
export interface TerminalExitEvent {
  id: string;
  exitCode: number;
  signal?: number;
}
export interface TerminalApi {
  /** Attach to the PTY owned by this panel's plugin, not a second shell. */
  attach(options?: { flowControl?: boolean }): Promise<TerminalAttachment>;
  write(id: string, data: string): Promise<void>;
  writeMotion?(id: string, data: string): void;
  acknowledge?(id: string, cursor: number): Promise<void>;
  resize(id: string, cols: number, rows: number): Promise<void>;
  close(id: string): Promise<void>;
  onOutput(listener: (event: TerminalOutputEvent) => void): () => void;
  onExit(listener: (event: TerminalExitEvent) => void): () => void;
}

/** Optional in-memory screen, distinct from the raw process transcript. */
export interface TerminalReplayFrame {
  data: string;
  cursor: number;
  cols: number;
  rows: number;
  /** Zero-based saved cursor row relative to the viewport, if a height
   * reduction left it below the last row addressable by escape sequences. */
  savedCursorRow?: number;
  /** Row-major normal-buffer positions padded with spaces only to replay
   * a soft wrap or style. Reflow must distinguish these from typed spaces. */
  normalBlanks?: readonly number[];
  /** xterm 6 retains the right side of alternate-screen lines on shrink.
   * VT-only consumers can ignore these cells and show the clipped frame. */
  alternateTails?: readonly {
    row: number;
    length: number;
    cells: readonly (readonly [
      column: number, width: number, text: string, fg: number, bg: number,
      extended?: number, link?: { uri: string; id?: string },
    ])[];
  }[];
}
export interface TerminalAttachment extends TerminalSessionInfo {
  frame?: TerminalReplayFrame;
  /** Grid used by the producer before the renderer measured its container. */
  size?: TerminalCreateOptions;
  /** Replay data may start with a parser prefix outside the retained offsets. */
  raw: string;
  baseOffset: number;
  nextCursor: number;
  alive: boolean;
  exitCode: number | null;
}
/** Backend-only port. The host validates ownership before exposing it over IPC. */
export interface PluginTerminalPort {
  /** Apply a user-initiated clear to a retained screen at a raw stream cursor. */
  clearScrollback?(through: number): void;
  /** Revalidate the stream lease without materializing its replay buffer. */
  assertAvailable?(): void;
  /** Host process ledger identity when the port is backed by an owned PTY. */
  readonly processId?: string | undefined;
  /** Backend-only identity for comparing live remote workspace PTYs. */
  remoteConnection?(): object | undefined;
  /** Release a surface. Only explicitly retained terminals can outlive a
   * view-only unmount. An ordinary close always ends the logical terminal. */
  close?(options?: { viewOnly: true }): void;
  snapshot(): TerminalAttachment;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  /** Hold producer reads until the consumer releases its backpressure lease. */
  pauseOutput?(): (() => void) | undefined;
  subscribe(
    output: (event: TerminalOutputEvent) => void,
    exit: (event: TerminalExitEvent) => void,
  ): () => void;
}
