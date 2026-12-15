import type { AgentRpc, RpcMessage } from "../transport/stdio-rpc";
import type { CodexFrame } from "./codex-children";

const highBytes = 32 * 1024 * 1024;
const highFrames = 4096;
type Entry = { frame: CodexFrame; bytes: number };

/** Each chat owns its pipe. Keep control replies readable during startup,
 * approval and Stop. Bound even the bursts we cannot throttle in those windows. */
export class CodexBacklog {
  private entries: Array<Entry | undefined> = [];
  private head = 0;
  private bytes = 0;
  private paused = false;
  private enabled = false;
  private overflow = false;

  constructor(private readonly rpc: AgentRpc) {}

  get length() { return this.entries.length - this.head; }

  check() {
    if (this.overflow) throw new Error("Codex output backlog exceeded its limit. Check the CLI session before continuing.");
  }

  push(frame: CodexFrame, bytes = Buffer.byteLength(JSON.stringify(frame.message))) {
    if (this.overflow) return;
    if (this.length >= 65536 || this.bytes + bytes > 4 * highBytes) {
      this.overflow = true;
      this.rpc.close();
      return;
    }
    this.entries.push({ frame, bytes });
    this.bytes += bytes;
    this.update();
  }

  shift(): Entry | undefined {
    this.check();
    const entry = this.entries[this.head];
    if (!entry) return;
    this.entries[this.head++] = undefined;
    this.bytes -= entry.bytes;
    if (this.head >= 1024 && this.head * 2 >= this.entries.length) {
      this.entries = this.entries.slice(this.head);
      this.head = 0;
    }
    this.update();
    return entry;
  }

  drainEarly(route: (message: RpcMessage, bytes: number) => void) {
    while (this.length) {
      const { frame, bytes } = this.shift()!;
      route(frame.message, bytes);
    }
    this.check();
  }

  throttle(enabled: boolean) {
    this.enabled = enabled;
    this.update();
  }

  private update() {
    if (!this.rpc.pauseReading || !this.rpc.resumeReading) return;
    if (this.paused) {
      if (this.enabled && (this.bytes > highBytes / 2 || this.length > highFrames / 2)) return;
      this.paused = false;
      this.rpc.resumeReading();
    } else if (this.enabled && (this.bytes >= highBytes || this.length >= highFrames)) {
      this.paused = true;
      this.rpc.pauseReading();
    }
  }
}
