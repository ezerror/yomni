import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import yauzl from "yauzl";
import { readBounded } from "./import.ts";

const MAX_ARCHIVE = 40 * 1024 * 1024;
const MAX_CONTENT = 80 * 1024 * 1024;
const MAX_ENTRIES = 128;

export async function withPetArchive<T>(archivePath: string, use: (manifest: string) => Promise<T>): Promise<T> {
  const bytes = await readBounded(archivePath, MAX_ARCHIVE);
  const root = await mkdtemp(path.join(tmpdir(), "yomni-pet-"));
  let zip: yauzl.ZipFile | undefined;
  try {
    zip = await new Promise<yauzl.ZipFile>((resolve, reject) =>
      yauzl.fromBuffer(bytes, { lazyEntries: true, validateEntrySizes: true, decodeStrings: true },
        (error, result) => error ? reject(error) : resolve(result!)));
    const manifests: string[] = [];
    const names = new Set<string>();
    let count = 0;
    let total = 0;
    await new Promise<void>((resolve, reject) => {
      const fail = (error: Error) => { zip?.close(); reject(error); };
      zip!.on("error", fail);
      zip!.on("end", resolve);
      zip!.on("entry", (entry: yauzl.Entry) => {
        void (async () => {
          const name = entry.fileName;
          const parts = name.replace(/\/$/, "").split("/");
          if (!name || name.includes("\\") || name.includes(":") || parts.some((part) => !part || part === "." || part === "..") || parts.length > 3)
            throw new Error("宠物包包含无效路径");
          if (names.has(name)) throw new Error("宠物包包含重复文件");
          names.add(name);
          if (++count > MAX_ENTRIES) throw new Error("宠物包文件过多");
          const mode = (entry.externalFileAttributes >>> 16) & 0xf000;
          if (mode === 0xa000) throw new Error("宠物包不能包含符号链接");
          if (name.endsWith("/")) { zip!.readEntry(); return; }
          total += entry.uncompressedSize;
          if (entry.uncompressedSize > 20 * 1024 * 1024 || total > MAX_CONTENT)
            throw new Error("宠物包内容超过大小限制");
          const target = path.join(root, ...parts);
          await mkdir(path.dirname(target), { recursive: true });
          const stream = await new Promise<NodeJS.ReadableStream>((ok, bad) =>
            zip!.openReadStream(entry, (error, result) => error ? bad(error) : ok(result!)));
          let seen = 0;
          const limit = new Transform({ transform(chunk: Buffer, _encoding, callback) {
            seen += chunk.length;
            callback(seen > entry.uncompressedSize ? new Error("宠物包文件大小无效") : null, chunk);
          }});
          await pipeline(stream, limit, createWriteStream(target, { flags: "wx" }));
          if (path.basename(name) === "pet.json") manifests.push(target);
          zip!.readEntry();
        })().catch(fail);
      });
      zip!.readEntry();
    });
    if (manifests.length !== 1) throw new Error("宠物包必须包含一个 pet.json");
    return await use(manifests[0]);
  } finally {
    zip?.close();
    await rm(root, { recursive: true, force: true });
  }
}
