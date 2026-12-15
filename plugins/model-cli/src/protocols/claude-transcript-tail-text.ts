import { open, stat } from "node:fs/promises";
import { readTranscriptRange, transcriptIdentity, transcriptVersion } from "../transcript-range";

/** A diagnostic snapshot must not follow a growing transcript or block on a pipe. */
export async function readClaudeTranscriptTailText(path: string, limit: number) {
  try {
    if (!(await stat(path)).isFile()) return null;
    const file = await open(path, "r");
    try {
      const before = await file.stat();
      if (!before.isFile() || !before.size) return null;
      const chunks: Buffer[] = [];
      const identity = transcriptIdentity(before);
      let offset = Math.max(0, before.size - limit);
      while (offset < before.size) {
        const range = await readTranscriptRange(file, offset, identity, before.size - offset);
        if (range.reset || range.fileSize !== before.size || range.nextByteOffset <= offset) return null;
        chunks.push(range.bytes);
        offset = range.nextByteOffset;
      }
      // The old handle can still be readable after a rename over the path.
      const after = await stat(path);
      if (transcriptVersion(before) !== transcriptVersion(after) || identity !== transcriptIdentity(after)) return null;
      return Buffer.concat(chunks).toString("utf8");
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}
