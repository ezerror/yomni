import { constants, type Stats } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";

export const transcriptChunkBytes = 256 * 1024;

/** A transcript path can point at a pipe without a writer. Open without
 * waiting for a peer, then check the same handle we are going to read. */
export async function openTranscript(path: string) {
  const file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error("Transcript is unavailable");
    return { file, info };
  } catch (error) {
    await file.close();
    throw error;
  }
}

export function transcriptIdentity(file: Stats) {
  return [file.dev, file.ino, file.birthtimeMs].join(":");
}

export function transcriptVersion(file: Stats) {
  return [file.dev, file.ino, file.size, file.mtimeMs, file.ctimeMs].join("/");
}

/** A continuation is a byte position on one file, independent of UTF-8
 * boundaries. Never join a new file to bytes from the previous one. */
export async function readTranscriptRange(
  file: FileHandle, offset: number, expectedIdentity?: string, limit = transcriptChunkBytes,
) {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1)
    throw new Error("Invalid transcript range");
  const start = await file.stat();
  if (!start.isFile()) throw new Error("Transcript is unavailable");
  const fileIdentity = transcriptIdentity(start);
  const reset = (fileSize: number) => ({
    bytes: Buffer.alloc(0), fileSize, fileIdentity, nextByteOffset: 0, hasMore: fileSize > 0, reset: true,
  });
  if (offset > start.size || (expectedIdentity !== undefined && expectedIdentity !== fileIdentity))
    return reset(start.size);
  const bytes = Buffer.alloc(Math.min(start.size - offset, limit, transcriptChunkBytes));
  let read = 0;
  while (read < bytes.length) {
    const { bytesRead } = await file.read(bytes, read, bytes.length - read, offset + read);
    if (!bytesRead) break;
    read += bytesRead;
  }
  const end = await file.stat();
  if (read !== bytes.length || end.size < start.size || transcriptIdentity(end) !== fileIdentity)
    return reset(end.size);
  const nextByteOffset = offset + read;
  return { bytes, fileIdentity, nextByteOffset, fileSize:end.size, hasMore: nextByteOffset < end.size, reset:false };
}
