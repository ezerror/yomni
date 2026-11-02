import { mkdir } from "node:fs/promises";
import { dirname, resolve, relative, isAbsolute } from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { createWriteStream } from "node:fs";
import yauzl from "yauzl";

export const PACKAGE_LIMIT = 50 * 1024 * 1024;
export class ZipLimitError extends Error {
  constructor(
    readonly reason: "entries" | "bytes",
    maxEntries: number,
    maxBytes: number,
  ) {
    super(
      `Package exceeds ${maxEntries} entries or ${maxBytes / 1024 / 1024} MB`,
    );
  }
}
export function childPath(root: string, name: string) {
  if (
    !name ||
    /[\\:\x00-\x1f]/.test(name) ||
    name
      .split("/")
      .some(
        (p) =>
          p === ".." ||
          /[. ]$/.test(p) ||
          /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p),
      )
  )
    throw new Error("Unsafe package path");
  const target = resolve(root, name);
  const rel = relative(root, target);
  if (!rel || rel.startsWith("..") || isAbsolute(rel))
    throw new Error("Package path escapes root");
  return target;
}
export async function extractZip(
  path: string,
  destination: string,
  signal: AbortSignal,
  limits = { maxEntries: 2000, maxBytes: PACKAGE_LIMIT },
) {
  const zip = await new Promise<yauzl.ZipFile>((resolve, reject) =>
    yauzl.open(
      path,
      { lazyEntries: true, validateEntrySizes: true, strictFileNames: true },
      (error, file) => (error ? reject(error) : resolve(file!)),
    ),
  );
  let total = 0,
    count = 0;
  const seen = new Set<string>();
  await new Promise<void>((resolve, reject) => {
    const fail = (error: unknown) => {
      zip.close();
      reject(error);
    };
    zip.on("error", fail);
    zip.on("end", resolve);
    zip.on("entry", (entry: yauzl.Entry) => {
      void (async () => {
        signal.throwIfAborted();
        if (++count > limits.maxEntries)
          throw new ZipLimitError(
            "entries",
            limits.maxEntries,
            limits.maxBytes,
          );
        if ((total += entry.uncompressedSize) > limits.maxBytes)
          throw new ZipLimitError("bytes", limits.maxEntries, limits.maxBytes);
        const name = entry.fileName.replace(/\/$/, "");
        const target = childPath(destination, name);
        const key = name.toLowerCase();
        if (seen.has(key)) throw new Error("Duplicate package path");
        seen.add(key);
        const mode = (entry.externalFileAttributes >>> 16) & 0xf000;
        if (mode && mode !== 0x8000 && mode !== 0x4000)
          throw new Error("Package links and special files are not supported");
        if (entry.fileName.endsWith("/"))
          await mkdir(target, { recursive: true });
        else {
          await mkdir(dirname(target), { recursive: true });
          const stream = await new Promise<NodeJS.ReadableStream>(
            (resolve, reject) =>
              zip.openReadStream(entry, (error, stream) =>
                error ? reject(error) : resolve(stream!),
              ),
          );
          let bytes = 0;
          await pipeline(
            stream,
            new Transform({
              transform(chunk, _encoding, callback) {
                bytes += chunk.length;
                callback(
                  bytes > entry.uncompressedSize
                    ? new Error("ZIP size mismatch")
                    : null,
                  chunk,
                );
              },
            }),
            createWriteStream(target, { flags: "wx" }),
            { signal },
          );
        }
        zip.readEntry();
      })().catch(fail);
    });
    if (signal.aborted) fail(signal.reason);
    else zip.readEntry();
  });
}
