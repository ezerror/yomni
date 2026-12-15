import { open, stat } from "node:fs/promises";

/** A diagnostic snapshot must not follow a growing transcript or block on a pipe. */
export async function readClaudeTranscriptTailText(path: string, limit: number) {
  try {
    if (!(await stat(path)).isFile()) return null;
    const file = await open(path, "r");
    try {
      const before = await file.stat();
      if (!before.isFile() || !before.size) return null;
      const bytes = Math.min(before.size, limit);
      const { buffer, bytesRead } = await file.read(Buffer.alloc(bytes), 0, bytes, before.size - bytes);
      const after = await file.stat();
      if (bytesRead !== bytes || before.size !== after.size || before.mtimeMs !== after.mtimeMs) return null;
      return buffer.toString("utf8");
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}
