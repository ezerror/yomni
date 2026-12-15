import { lstat, type FileHandle } from "node:fs/promises";
import { pipeline, type Readable } from "node:stream";
import { createZstdDecompress } from "node:zlib";

/** A synthetic input appended by Codex after a user interrupt. */
export function isCodexInterruptNotice(text: string | undefined) {
  return !!text && /^\s*<turn_aborted>\s*The user interrupted the previous turn on purpose\.[^<]*<\/turn_aborted>\s*$/.test(text);
}

// Codex may replace an idle rollout in place. Never search another home or
// directory by thread ID. The caller still verifies the thread in session_meta.
export async function codexRolloutPath(path: string) {
  if (!path.endsWith(".jsonl") && !path.endsWith(".jsonl.zst")) return path;
  const plain = path.replace(/\.zst$/, "");
  for (const candidate of [plain, plain + ".zst"]) {
    const info = await lstat(candidate).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (!info) continue;
    if (!info.isFile()) throw new Error("Transcript is unavailable");
    return candidate;
  }
  return path;
}

/** One bounded file snapshot. The consumer reads errors from the returned stream. */
export function transcriptStream(file: FileHandle, path: string, size: number, signal: AbortSignal): Readable {
  const source = file.createReadStream({ autoClose: false, end: size - 1, signal });
  if (!path.endsWith(".jsonl.zst")) return source;
  const decoded = createZstdDecompress();
  pipeline(source, decoded, () => { /* stream errors reach the reader */ });
  return decoded;
}
