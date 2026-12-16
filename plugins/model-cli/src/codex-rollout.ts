import { lstat, type FileHandle } from "node:fs/promises";
import { posix, win32 } from "node:path";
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
  return await existingRollout(path) ?? path;
}

async function existingRollout(path: string) {
  const plain = path.replace(/\.zst$/, "");
  for (const candidate of [plain, plain + ".zst"]) {
    const info = await lstat(candidate).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (!info) continue;
    if (!info.isFile()) throw new Error("Transcript is unavailable");
    return candidate;
  }
}

// The server can return an extended drive spelling or the canonical form
// of a configured home. Compare those spellings only, open the original path.
function belongsToHome(path: string, home: string) {
  const windows = /^(?:[A-Za-z]:[\\/]|\\\\)/.test(home);
  const paths = windows ? win32 : posix;
  const compare = (value: string) => windows
    ? value.replace(/^\\\\\?\\(?=[a-z]:[\\/])/i, "")
    : value;
  const root = compare(home);
  const file = compare(path);
  if (!paths.isAbsolute(root) || !paths.isAbsolute(file)) return false;
  if (windows && /^[/\\]{2}[?.][/\\]/.test(file)) return false;
  if (file.split(windows ? /[\\/]/ : "/").some(part => part === "." || part === "..")) return false;
  const tail = paths.relative(root, file).split(paths.sep).join("/");
  return /^(?:sessions\/\d{4}\/\d{2}\/\d{2}|archived_sessions)\/rollout-[^/:\0]+\.jsonl(?:\.zst)?$/.test(tail);
}

export async function codexHandoffRollout(path: string, homes: readonly string[]) {
  if (typeof path !== "string" || !homes.some(home => belongsToHome(path, home)))
    throw new Error("Check the original Codex account and conversation before continuing.");
  return existingRollout(path);
}

/** One bounded file snapshot. The consumer reads errors from the returned stream. */
export function transcriptStream(file: FileHandle, path: string, size: number, signal: AbortSignal): Readable {
  const source = file.createReadStream({ autoClose: false, end: size - 1, signal });
  if (!path.endsWith(".jsonl.zst")) return source;
  const decoded = createZstdDecompress();
  pipeline(source, decoded, () => { /* stream errors reach the reader */ });
  return decoded;
}
