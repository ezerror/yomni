import { advancePartialEscapeTail } from "./terminal-partial-escape-tail";
import { terminalOscDirectory } from "../shared/terminal-osc-directory";

const maxChars = 1_000_000;
const chunkSize = 8_192;
const surrogatePair = /[\uD800-\uDBFF][\uDC00-\uDFFF]/;

/** Retain a bounded replay without rebuilding the whole scrollback for every PTY write. */
export class TerminalReplayBuffer {
  private readonly chunks: string[] = [];
  private length = 0;
  private escapePrefix = "";
  private replayDirectory = "";
  private replayLink = "";

  constructor(private start = 0) {}

  get baseOffset() { return this.start; }
  get nextCursor() { return this.start + this.length; }

  append(data: string) {
    if (!data) return;
    const tailIndex = this.chunks.length - 1;
    const tail = this.chunks[tailIndex];
    if (tail && tail.length + data.length <= chunkSize) this.chunks[tailIndex] = tail + data;
    else this.chunks.push(data);
    this.length += data.length;
    let excess = this.length - maxChars;
    while (excess > 0) {
      const chunk = this.chunks[0]!;
      let remove = Math.min(excess, chunk.length);
      if (surrogatePair.test(chunk[remove - 1]! + (chunk[remove] ?? this.chunks[1]?.[0] ?? "")))
        remove++;
      if (remove > chunk.length) {
        this.discard(chunk);
        this.chunks.shift();
        this.discard(this.chunks[0]![0]!);
        this.chunks[0] = this.chunks[0]!.slice(1);
        if (!this.chunks[0]) this.chunks.shift();
      } else {
        this.discard(chunk.slice(0, remove));
        if (remove === chunk.length) this.chunks.shift();
        else this.chunks[0] = chunk.slice(remove);
      }
      excess -= remove;
    }
  }

  private discard(data: string) {
    this.escapePrefix = advancePartialEscapeTail(this.escapePrefix, data, this.rememberContext);
    this.length -= data.length;
    this.start += data.length;
  }

  private readonly rememberContext = (sequence: string) => {
    if (sequence === "\x1bc") {
      // RIS clears the emulator's hyperlink attribute while the shell keeps its cwd.
      this.replayLink = "";
    } else if (sequence.startsWith("\x1b]7;")) {
      if (terminalOscDirectory(sequence.slice(4))) this.replayDirectory = sequence + "\x07";
    } else if (sequence.startsWith("\x1b]8;")) {
      const paramsEnd = sequence.indexOf(";", 4);
      if (paramsEnd < 0) return;
      if (paramsEnd < sequence.length - 1) this.replayLink = sequence + "\x07";
      else if (!sequence.slice(4, paramsEnd).trim()) this.replayLink = "";
    }
  };

  slice(cursor: number) {
    let skip = Math.max(0, cursor - this.start);
    const result: string[] = [];
    for (const chunk of this.chunks) {
      if (skip < chunk.length) result.push(chunk.slice(skip));
      skip = Math.max(0, skip - chunk.length);
    }
    return result.join("");
  }

  replay() {
    return this.replayDirectory + this.replayLink + this.escapePrefix + this.slice(this.start);
  }
}
