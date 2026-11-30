import { fileCommand } from "./files";
import { TEXT_PAGE_BYTES } from "./preview-formats";

type Anchor = { line: number; offset: number };
type Chunk = {
  content: string;
  version: string;
  identity?: string;
  nextOffset: number;
  eof: boolean;
};
type Index = { version: string; identity?: string; anchors: Anchor[] };
export type TextPreviewPage = {
  offset: number;
  nextOffset: number;
  eof: boolean;
  startLine?: number;
  identity?: string;
};
export type TextPreviewRequest = {
  offset?: unknown;
  line?: unknown;
  version?: unknown;
  identity?: unknown;
};
const indexes = new Map<string, Index>();
const scanSize = 1024 * 1024;

async function chunk(
  path: string,
  offset: number,
  length: number,
  version?: string,
  identity?: string,
): Promise<Chunk> {
  return fileCommand("yomni.fs.read", {
    operation: "readChunk",
    path,
    offset,
    length,
    ...(version !== undefined ? { expectedVersion: version } : {}),
    ...(identity !== undefined ? { expectedIdentity: identity } : {}),
  });
}

/** Reuse bounded, versioned line starts without retaining file content. */
async function seek(
  path: string,
  requested: number,
  version: string,
  identity?: string,
) {
  const cached = indexes.get(path);
  const index =
    cached?.version === version && (!identity || cached.identity === identity)
      ? cached
      : { version, identity, anchors: [{ line: 1, offset: 0 }] };
  indexes.delete(path);
  indexes.set(path, index);
  if (indexes.size > 8) indexes.delete(indexes.keys().next().value!);
  const remember = (anchor: Anchor) => {
    if (anchor.line <= index.anchors.at(-1)!.line) return;
    index.anchors.push(anchor);
    if (index.anchors.length > 512) index.anchors.splice(1, 1);
  };
  let point = index.anchors.length - 1;
  while (index.anchors[point]!.line > requested) point--;
  let found = index.anchors[point]!;
  let scan = found.offset;
  try {
    while (found.line < requested) {
      const block = await chunk(path, scan, scanSize, version, index.identity);
      index.identity ??= block.identity;
      const bytes = Buffer.from(block.content, "base64");
      if (bytes.includes(0)) return { binary: true } as const;
      let { line, offset } = found;
      for (
        let end = bytes.indexOf(10);
        end >= 0;
        end = bytes.indexOf(10, end + 1)
      ) {
        offset = scan + end + 1;
        if (++line === requested) break;
      }
      found = { line, offset };
      remember(found);
      if (block.eof || block.nextOffset <= scan) break;
      scan = block.nextOffset;
    }
    return { ...found, identity: index.identity };
  } catch (error) {
    // Failed verification also invalidates any offsets learned from this version.
    if (indexes.get(path) === index) indexes.delete(path);
    throw error;
  }
}

export async function readTextPreview(
  path: string,
  version: string,
  request: TextPreviewRequest,
) {
  const offset = request.offset ?? 0;
  const line = request.line;
  if (
    typeof offset !== "number" ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    (line !== undefined &&
      (typeof line !== "number" ||
        !Number.isSafeInteger(line) ||
        line < 1 ||
        request.offset !== undefined))
  )
    throw new Error("Invalid text preview position");
  const expectedVersion =
    typeof request.version === "string" ? request.version : version;
  const identity =
    typeof request.identity === "string" ? request.identity : undefined;
  const position =
    typeof line === "number"
      ? await seek(path, line, expectedVersion, identity)
      : { offset, line: offset === 0 ? 1 : undefined, identity };
  if ("binary" in position)
    return { previewKind: "unsupported" as const, readOnly: true };
  const page = await chunk(
    path,
    position.offset,
    TEXT_PAGE_BYTES,
    expectedVersion,
    position.identity,
  ).catch((error) => {
    if (indexes.get(path)?.version === expectedVersion) indexes.delete(path);
    throw error;
  });
  let bytes = Buffer.from(page.content, "base64");
  if (bytes.includes(0))
    return { previewKind: "unsupported" as const, readOnly: true };
  if (!page.eof && bytes.length) {
    let lead = bytes.length - 1;
    while (lead > 0 && (bytes[lead]! & 0xc0) === 0x80) lead--;
    const first = bytes[lead]!;
    const width = first < 0x80 ? 1 : first < 0xe0 ? 2 : first < 0xf0 ? 3 : 4;
    if (lead + width > bytes.length) bytes = bytes.subarray(0, lead);
    const lastNewline = bytes.lastIndexOf(10);
    if (lastNewline >= 0) bytes = bytes.subarray(0, lastNewline + 1);
  }
  return {
    version: page.version,
    content: bytes.toString("utf8"),
    readOnly: true,
    textPage: {
      offset: position.offset,
      nextOffset: position.offset + bytes.length,
      eof: page.eof,
      startLine: position.line,
      identity: page.identity,
    },
  };
}
