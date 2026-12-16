import { stat } from "node:fs/promises";
import { openTranscript, transcriptIdentity, transcriptVersion } from "./transcript-range";

type Limits = { chunkBytes: number; maxScanBytes: number; floor?: number; includeFragment?: boolean };
type Visit<T> = (region: Buffer, position: number, separated: boolean) => T | undefined;

// Request byte ranges from the tail. The caller fills each buffer before
// resuming. A split UTF-8 scalar is decoded only after its line is complete.
export function* transcriptRegions<T>(size: number, limits: Limits, visit: Visit<T>) {
  const { maxScanBytes, chunkBytes, floor = 0 } = limits;
  if (![size, maxScanBytes, chunkBytes, floor].every(n => Number.isSafeInteger(n) && n >= 0) || !chunkBytes)
    throw new Error("Invalid transcript range");
  const start = Math.max(0, size - maxScanBytes);
  let end = size;
  let lineEnd = size;
  const pending: Buffer[] = [];
  while (end > start && (lineEnd > floor || (lineEnd === floor && lineEnd < size))) {
    const length = Math.min(end - start, chunkBytes);
    const position = end - length;
    const bytes = Buffer.alloc(length);
    yield { bytes, position };
    end = position;
    const atStart = position === 0 || (position === start && limits.includeFragment);
    const boundary = atStart ? -1 : bytes.indexOf(10);
    if (!atStart && boundary < 0) {
      pending.push(bytes);
      continue;
    }
    const index = boundary + 1;
    const part = bytes.subarray(index);
    const whole = pending.length ? Buffer.concat([part, ...pending.reverse()]) : part;
    pending.length = 0;
    // The previous snapshot may end inside a record or directly before
    // its newline. Skip only the lines whose LF was already observed.
    const offset = position + index;
    const skip = offset < floor ? whole.lastIndexOf(10, floor - offset - 1) + 1 : 0;
    const region = whole.subarray(skip);
    if (region.length || (limits.includeFragment && lineEnd !== size)) {
      const found = visit(region, offset + skip, lineEnd !== size);
      if (found !== undefined) return found;
    }
    if (boundary < 0) break;
    lineEnd = position + boundary;
    if (boundary) pending.push(bytes.subarray(0, boundary));
  }
  return undefined;
}

/** Only publish a result for a stable file. An old handle can still be
 * readable after a rename over the path. */
export async function scanFileRegionsBackwardAsync<T>(
  path: string, limits: Limits, visit: Visit<T>, keepReading = () => true, onError?: () => void,
): Promise<T | undefined> {
  if (!keepReading()) return;
  try {
    const { file, info: before } = await openTranscript(path);
    try {
      const reader = transcriptRegions(before.size, limits, visit);
      for (let step = reader.next(); ; step = reader.next()) {
        if (!keepReading()) return;
        if (step.done) {
          const after = await stat(path);
          if (transcriptVersion(before) !== transcriptVersion(after) || transcriptIdentity(before) !== transcriptIdentity(after))
            throw new Error("Transcript changed");
          return step.value;
        }
        const { bytes, position } = step.value;
        let loaded = 0;
        while (loaded < bytes.length) {
          const { bytesRead } = await file.read(bytes, loaded, bytes.length - loaded, position + loaded);
          if (!bytesRead) throw new Error("Transcript changed");
          loaded += bytesRead;
          if (!keepReading()) return;
        }
      }
    } finally {
      await file.close();
    }
  } catch {
    onError?.();
    return;
  }
}
