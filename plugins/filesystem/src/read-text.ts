import { open } from "./files";
import type { ToolContext } from "@yomni/plugin-sdk/agent";
import { readOptions } from "./read-options";
import { decodeText, type TextEncoding } from "./codec";
import { hash } from "./file-snapshot";

interface ReadInput {
  path: string;
  startLine?: number;
  endLine?: number;
  maxLines?: number;
  encoding?: TextEncoding;
  version?: string;
}
/** Read and decode the complete file, then select an optional inclusive line range. */
export async function readText(
  target: string,
  input: ReadInput,
  context: ToolContext,
  observeComplete?: (contentHash: string) => void,
) {
  input = readOptions(input, true);
  const file = await open(target, "r");
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error("Expected a regular file");
    const version = `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
    if (input.version && input.version !== version)
      throw new Error("File changed between reads; restart reading");
    context.signal.throwIfAborted();
    const buffer = Buffer.alloc(info.size);
    let count = 0;
    while (count < buffer.length) {
      context.signal.throwIfAborted();
      const read = await file.read(buffer, count, buffer.length - count, count);
      if (!read.bytesRead) break;
      count += read.bytesRead;
    }
    context.signal.throwIfAborted();
    await file.stat();
    if (count !== buffer.length) throw new Error("File changed while reading");
    const { text, encoding } = decodeText(
      buffer.subarray(0, count),
      input.encoding,
    );
    const body = text.replace(/^\uFEFF/, "");
    const lines = body ? body.split(/\r?\n/) : [];
    if (body.endsWith("\n")) lines.pop();
    const start = input.startLine ?? 1;
    const end = Math.min(lines.length, start - 1 + input.maxLines!);
    const selected: string[] = [];
    for (let index = start - 1; index < end; index++) {
      context.signal.throwIfAborted();
      selected.push(`${index + 1}: ${lines[index]!}`);
    }
    const nextLine = start + selected.length;
    const hasMore = nextLine <= lines.length;
    if (observeComplete && start === 1 && !hasMore)
      observeComplete(hash(buffer));
    return {
      type: "file",
      path: input.path,
      encoding,
      version,
      totalLines: lines.length,
      startLine: start,
      endLine: selected.length ? end : start - 1,
      content: selected.join("\n"),
      hasMore,
      ...(hasMore ? { nextLine } : {}),
    };
  } finally {
    await file.close();
  }
}
