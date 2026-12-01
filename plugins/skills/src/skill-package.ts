import {
  mkdir,
  open,
  readdir,
  lstat,
  writeFile,
  realpath,
} from "@yomni/plugin-sdk/workspace-fs";
import {
  dirname,
  join,
  resolve,
  relative,
  isAbsolute,
  isRemotePath,
  remotePath,
} from "@yomni/plugin-sdk/workspace-path";
import { createHash } from "node:crypto";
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
  limits: {
    maxEntries: number;
    maxBytes: number;
    deferSpecialFiles?: boolean;
  } = {
    maxEntries: 2000,
    maxBytes: PACKAGE_LIMIT,
  },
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
  const unsupported: string[] = [];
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
        if (mode && mode !== 0x8000 && mode !== 0x4000) {
          if (!limits.deferSpecialFiles)
            throw new Error(
              "Package links and special files are not supported",
            );
          unsupported.push(target);
          zip.readEntry();
          return;
        }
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
  return unsupported;
}
export async function copyPackage(
  source: string,
  target: string,
  signal: AbortSignal,
  onFile?: (relativePath: string, content: Buffer) => void,
) {
  await mkdir(target, { recursive: true });
  source = await realpath(source);
  target = await realpath(target);
  const nested = relative(source, target);
  if (!nested || (!nested.startsWith("..") && !isAbsolute(nested)))
    throw new Error(
      "Skill source contains the installation directory; choose a dedicated skill folder",
    );
  let total = 0,
    count = 0;
  const hash = createHash("sha256");
  async function walk(directory: string, prefix: string) {
    const entries = (await readdir(directory)).sort();
    for (const name of entries) {
      signal.throwIfAborted();
      if ([".git", "node_modules", ".yomni-install.json"].includes(name))
        continue;
      const src = join(directory, name),
        rel = prefix + name;
      const dst = childPath(target, rel),
        info = await lstat(src);
      if (++count > 2000 || info.isSymbolicLink())
        throw new Error("Package has too many entries or symbolic links");
      if (info.isDirectory()) {
        await mkdir(dst, { recursive: true });
        await walk(src, rel + "/");
      } else if (info.isFile()) {
        if ((total += info.size) > PACKAGE_LIMIT)
          throw new Error("Package exceeds 50 MB");
        const file = await open(src, "r");
        let content: Buffer;
        try {
          content = Buffer.alloc(info.size + 1);
          const { bytesRead } = await file.read(content, 0, content.length, 0);
          if (bytesRead !== info.size)
            throw new Error("Source changed during installation");
          content = content.subarray(0, bytesRead);
        } finally {
          await file.close();
        }
        hash.update(rel).update("\0").update(content).update("\0");
        await mkdir(dirname(dst), { recursive: true });
        await writeFile(dst, content, { flag: "wx", mode: info.mode & 0o777 });
        onFile?.(rel, content);
      } else throw new Error("Unsupported package entry");
    }
  }
  await mkdir(target, { recursive: true });
  await walk(source, "");
  return hash.digest("hex");
}
export async function findSkills(
  root: string,
  signal?: AbortSignal,
): Promise<string[]> {
  const found: string[] = [];
  let visited = 0;
  async function walk(dir: string, depth: number) {
    signal?.throwIfAborted();
    if (++visited > 2000)
      throw new Error("Too many directories; select a skill subdirectory");
    if (depth > 12) return;
    const entries = await readdir(dir, { withFileTypes: true });
    if (entries.some((e) => e.name === "SKILL.md" && e.isFile())) {
      found.push(dir);
      return;
    }
    for (const entry of entries)
      if (entry.isDirectory() && ![".git", "node_modules"].includes(entry.name))
        await walk(join(dir, entry.name), depth + 1);
  }
  await walk(root, 0);
  return found;
}
