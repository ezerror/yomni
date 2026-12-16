import type { Readable, Writable } from "node:stream";
import type { ProcessStart } from "./process-adapter";

export type PtyRequest =
  | { type: "start"; input: ProcessStart }
  | { type: "write"; data: string }
  | { type: "resize"; cols: number; rows: number }
  | { type: "pause"; value: boolean }
  | { type: "stop" };
export type PtyReply =
  | { type: "started"; pid: number }
  | { type: "data"; data: string }
  | { type: "exit"; code: number | null; signal?: string }
  | { type: "failure"; message: string; code?: string };

// Frames are UTF-8 JSON lines. Terminal newlines and surrogate halves are
// escaped by JSON. An invalid frame ends only that connection.
export function receive<T>(
  stream: Readable,
  handle: (message: T) => void,
  invalid: () => void,
) {
  let pending = "";
  stream.setEncoding("utf8");
  function consume(chunk: string) {
    const data = pending + chunk;
    let from = 0;
    for (;;) {
      const end = data.indexOf("\n", from);
      if (end < 0) break;
      let parsed: T;
      try {
        parsed = JSON.parse(data.slice(from, end));
      } catch {
        stream.off("data", consume);
        invalid();
        return;
      }
      from = end + 1;
      handle(parsed);
    }
    pending = data.slice(from);
    if (pending.length > 8 * 1024 * 1024) {
      stream.off("data", consume);
      invalid();
    }
  }
  stream.on("data", consume);
  return () => stream.off("data", consume);
}

export function send(stream: Writable, message: PtyRequest | PtyReply) {
  return stream.write(JSON.stringify(message) + "\n");
}
