import type { FileSnapshotResult } from "@yomni/contracts";
import { createHash } from "node:crypto";
import { fileCommand } from "./files";
import { decodeText, type TextEncoding } from "./codec";
export const FILE_LIMIT = 2 * 1024 * 1024;
export const hash = (bytes: Buffer | string) =>
  createHash("sha256").update(bytes).digest("hex");
export async function snapshot(path: string, encoding?: TextEncoding) {
  const value = await fileCommand<FileSnapshotResult | null>("yomni.fs.read", {
    operation: "snapshot",
    path,
    maxBytes: FILE_LIMIT,
  });
  if (!value) return null;
  const bytes = Buffer.from(value.content, "base64");
  if (bytes.length > FILE_LIMIT) throw new Error("File exceeds 2 MiB");
  return {
    ...decodeText(bytes, encoding),
    hash: hash(bytes),
    mode: value.mode as number,
    size: bytes.length,
    identity: value.version as string,
    version: value.version as string,
  };
}
