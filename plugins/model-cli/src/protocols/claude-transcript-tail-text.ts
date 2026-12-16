import { transcriptChunkBytes } from "../transcript-range";
import { scanFileRegionsBackwardAsync } from "../transcript-regions";

/** Read at most one extra byte to prove a JSONL record begins at the
 * diagnostic limit. A fragment that looks like JSON is still a fragment. */
export async function readClaudeTranscriptTailText(
  path: string, limit: number, wholeLines = false, keepReading = () => true,
) {
  if (!Number.isSafeInteger(limit) || limit <= 0) return null;
  const parts: string[] = [];
  let failed = false;
  await scanFileRegionsBackwardAsync(path, {
    chunkBytes: transcriptChunkBytes,
    maxScanBytes: wholeLines ? limit + 1 : limit,
    includeFragment: !wholeLines,
  }, (region, _, separated) => {
    parts.push(region.toString("utf8") + (separated ? "\n" : ""));
    return undefined;
  }, keepReading, () => { failed = true; });
  if (failed || !keepReading() || !parts.length) return null;
  const text = parts.reverse().join("");
  if (!wholeLines || Buffer.byteLength(text) <= limit) return text;
  // The scan reached byte zero with a record one byte over budget.
  const next = text.indexOf("\n");
  return next < 0 ? null : text.slice(next + 1);
}
