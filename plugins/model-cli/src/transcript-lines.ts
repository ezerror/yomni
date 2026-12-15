import type { Readable } from "node:stream";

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
