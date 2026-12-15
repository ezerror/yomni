import type { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";

export const transcriptRecordLimit = 10 * 1024 * 1024;

export function transcriptCursor(start = 0) {
  return {
    consumedThrough: start,
    bytesRead: 0,
    trailingPartialLine: null as string | null,
    skippedRecords: [] as { byteOffset: number; approximateBytes: number }[],
  };
}

// Keep byte offsets independent of UTF-8 decoding. Once a row exceeds the
// budget, count bytes without retaining payload until the next LF.
export async function* transcriptLines(
  stream: Readable,
  cursor: ReturnType<typeof transcriptCursor>,
  signal?: AbortSignal,
) {
  const parts: Buffer[] = [];
  let length = 0;
  const decode = () => (parts.length === 1 ? parts[0]! : Buffer.concat(parts, length)).toString("utf8");
  const skipped = () => {
    if (cursor.skippedRecords.length < 32)
      cursor.skippedRecords.push({ byteOffset: cursor.consumedThrough, approximateBytes: length });
  };
  for await (const chunk of stream) {
    signal?.throwIfAborted();
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    cursor.bytesRead += bytes.length;
    let start = 0;
    while (start < bytes.length) {
      const lf = bytes.indexOf(10, start);
      const end = lf < 0 ? bytes.length : lf;
      length += end - start;
      if (length > transcriptRecordLimit) parts.length = 0;
      else if (end > start) parts.push(bytes.subarray(start, end));
      if (lf < 0) break;
      if (length > transcriptRecordLimit) skipped();
      else {
        const line = decode();
        yield line.endsWith("\r") ? line.slice(0, -1) : line;
        signal?.throwIfAborted();
      }
      cursor.consumedThrough += length + 1;
      parts.length = 0;
      length = 0;
      start = lf + 1;
    }
  }
  signal?.throwIfAborted();
  if (length > transcriptRecordLimit) skipped();
  else if (length) cursor.trailingPartialLine = decode();
}

// Snapshot scans may parse a valid final JSON value without an LF. A reader
// following a growing file must instead resume at the last complete record.
export async function* snapshotLines(stream: Readable, cursor: ReturnType<typeof transcriptCursor>, signal: AbortSignal) {
  yield* transcriptLines(stream, cursor, signal);
  if (cursor.trailingPartialLine !== null) yield cursor.trailingPartialLine;
}

// Strict readers count decoded UTF-8 bytes, including replacement characters
// from an incomplete final sequence. The scanner above tracks raw file offsets.
export async function* splitTranscriptStreamLines(
  stream: AsyncIterable<Buffer | string>,
  maxRecordBytes = Infinity,
  // A string replaces the row, undefined rejects it. Only discovery may
  // explicitly opt into keeping the complete original by returning null.
  oversizedLine?: (head: string) => string | undefined | null,
) {
  let fragments: string[] = [];
  let length = 0;
  let replacement: string | undefined | null;
  const append = (text: string) => {
    if (!text) return;
    length += Buffer.byteLength(text);
    if (typeof replacement === "string") return;
    if (replacement === null || length <= maxRecordBytes) {
      fragments.push(text);
      return;
    }
    let head = "";
    for (const part of fragments) {
      head += part.slice(0, 1024 - head.length);
      if (head.length === 1024) break;
    }
    replacement = oversizedLine?.(head + text.slice(0, 1024 - head.length));
    if (replacement === null) {
      fragments.push(text);
      return;
    }
    fragments = [];
    if (replacement === undefined)
      throw new Error(`Session transcript record exceeds ${maxRecordBytes} byte limit`);
  };
  const emit = (terminated: boolean) => {
    const row = { line: replacement ?? fragments.join(""), byteLength: length + Number(terminated), terminated };
    length = 0;
    fragments = [];
    replacement = undefined;
    return row;
  };
  for await (const text of decodedChunks(stream)) {
    let start = 0;
    for (let lf = text.indexOf("\n"); lf !== -1; lf = text.indexOf("\n", start)) {
      append(text.slice(start, lf));
      yield emit(true);
      start = lf + 1;
    }
    append(text.slice(start));
  }
  yield emit(false);
}

async function* decodedChunks(stream: AsyncIterable<Buffer | string>) {
  const decoder = new StringDecoder("utf8");
  let high = "";
  for await (const chunk of stream) {
    const text = high + (typeof chunk === "string" ? decoder.end() + chunk : decoder.write(chunk));
    const last = text.charCodeAt(text.length - 1);
    high = last >= 0xd800 && last <= 0xdbff ? text.slice(-1) : "";
    if (text.length > high.length) yield high ? text.slice(0, -1) : text;
  }
  yield high + decoder.end();
}
