import type { FileData } from "./file-tabs";

export type PagedTextRead = { version: string; identity?: string } & (
  | { offset: number }
  | { line: number }
);

export async function readPagedText(
  file: Pick<FileData, "version" | "size" | "textPage">,
  load: (request: PagedTextRead) => Promise<FileData>,
  signal: AbortSignal,
): Promise<string> {
  const parts: string[] = [];
  let offset = 0;
  let identity = file.textPage?.identity;
  for (;;) {
    signal.throwIfAborted();
    const next = await load({ offset, version: file.version, identity });
    signal.throwIfAborted();
    const metadata = next.textPage;
    if (
      !metadata ||
      next.version !== file.version ||
      next.size !== file.size ||
      (identity !== undefined && metadata.identity !== identity) ||
      metadata.offset !== offset ||
      !Number.isSafeInteger(metadata.nextOffset) ||
      metadata.nextOffset < offset ||
      metadata.nextOffset > file.size ||
      metadata.eof !== (metadata.nextOffset === file.size) ||
      (!metadata.eof && metadata.nextOffset === offset)
    ) {
      throw new Error("Cannot finish reading this version of the file");
    }
    identity ??= metadata.identity;
    parts.push(next.content);
    if (metadata.eof) return parts.join("");
    offset = metadata.nextOffset;
  }
}
