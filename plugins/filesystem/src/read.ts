import { opendir, realpath, stat } from "./files";
import { localPath } from "./write-path";
import { readText } from "./read-text";
import type { ToolContext } from "@yomni/plugin-sdk/agent";
import { extensionOf, mediaExtensions, readMedia } from "./media";
import { readOptions } from "./read-options";
import { hash } from "./file-snapshot";
import { isRemotePath } from "@yomni/plugin-sdk/workspace-path";
import type { PdfTextExtractor } from "./media-extractor";

export async function readWorkspace(
  input: unknown,
  context: ToolContext,
  resourcePath?: string,
  observeComplete?: (
    requested: string,
    target: string,
    contentHash: string,
  ) => void,
  extractPdfText?: PdfTextExtractor,
): Promise<unknown> {
  const options = readOptions(
    input as {
      path: string;
      startLine?: number;
      endLine?: number;
      maxLines?: number;
      offset?: number;
      version?: string;
    },
    true,
  );
  const { path, offset = 0 } = options;
  context.signal.throwIfAborted();
  const target = localPath(context.workspacePath ?? process.cwd(), path);
  const initial = await stat(target);
  if (initial.isDirectory()) {
    if (options.endLine !== undefined)
      throw new Error("Directories use offset, not endLine");
    if (!Number.isSafeInteger(offset) || offset < 0)
      throw new Error("Invalid directory offset");
    const entries: { name: string; type: string }[] = [];
    for await (const entry of await opendir(target)) {
      context.signal.throwIfAborted();
      if (entries.length >= 50000)
        throw new Error(
          "Directory exceeds 50000 entries; read a narrower directory",
        );
      entries.push({
        name: entry.name,
        type: entry.isSymbolicLink()
          ? "symlink"
          : entry.isDirectory()
            ? "directory"
            : "file",
      });
    }
    entries.sort((left, right) =>
      left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
    );
    // SFTP timestamps have second precision and cannot establish a consistent
    // listing. The returned entry digest already detects changes between pages.
    const latest = isRemotePath(target) ? initial : await stat(target);
    if (
      initial.mtimeMs !== latest.mtimeMs ||
      initial.ctimeMs !== latest.ctimeMs
    )
      throw new Error("Directory changed while reading");
    const version = hash(JSON.stringify(entries));
    if (options.version && options.version !== version)
      throw new Error("Directory changed between pages; restart reading");
    const page = entries.slice(offset, offset + 200),
      hasMore = offset + page.length < entries.length;
    return {
      type: "directory",
      path,
      entries: page,
      version,
      empty: offset === 0 && entries.length === 0,
      hasMore,
      ...(hasMore ? { nextOffset: offset + page.length } : {}),
    };
  }
  if (mediaExtensions.has(extensionOf(target))) {
    if (!resourcePath)
      throw new Error("Filesystem media resources are unavailable");
    const options = input as Parameters<typeof readMedia>[1] & {
      offset?: number;
    };
    if (options.offset !== undefined)
      throw new Error(
        "Images/documents use startLine/maxLines, not directory offset",
      );
    return readMedia(target, options, context, resourcePath, extractPdfText);
  }
  if (options.offset !== undefined)
    throw new Error("Text files use line ranges, not offset");
  if (!observeComplete || options.startLine !== 1)
    return readText(target, input as Parameters<typeof readText>[1], context);

  const actual = await realpath(target);
  return readText(
    actual,
    input as Parameters<typeof readText>[1],
    context,
    (contentHash) => observeComplete(target, actual, contentHash),
  );
}
