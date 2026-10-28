import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  open,
  readFile,
  writeFile,
  rename,
  rm,
  cp,
  stat,
  type FileHandle,
} from "node:fs/promises";
import { join, resolve, relative, isAbsolute } from "node:path";
import { MAX_ORIGINAL_BYTES, MAX_TRANSFER_BYTES } from "./originals.ts";

type Asset = { id: string; name: string; mime: string; size: number };
type Transfer = Asset & {
  library: string;
  document: string;
  offset: number;
  file: FileHandle;
  path: string;
  busy: boolean;
};
/** Inline document attachments share the original-file transfer budget, independent of document text. */
export class AttachmentStore {
  private transfers = new Map<string, Transfer>();
  private closing = false;
  constructor(private root: string) {}
  private directory(library: string, document: string) {
    if (!/^[\w-]{1,160}$/.test(document)) throw new Error("附件所属文档无效");
    return join(
      this.root,
      "projects",
      createHash("sha256").update(library).digest("hex"),
      "attachments",
      document,
    );
  }
  private file(
    library: string,
    document: string,
    id: string,
    extension: string,
  ) {
    if (!/^[\w-]{1,160}$/.test(id)) throw new Error("附件标识无效");
    return join(this.directory(library, document), id + extension);
  }
  async begin(
    library: string,
    document: string,
    name: string,
    mime: string,
    size: number,
  ) {
    if (
      this.closing ||
      !Number.isSafeInteger(size) ||
      size < 1 ||
      size > MAX_ORIGINAL_BYTES ||
      !name.trim() ||
      name.length > 255 ||
      /[\\/\x00-\x1f]/.test(name) ||
      mime.length > 160
    )
      throw new Error("附件无效，请选择不超过 40 MiB 的文件");
    const id = randomUUID(),
      path = this.file(library, document, id, ".part");
    await mkdir(this.directory(library, document), { recursive: true });
    const file = await open(path, "wx");
    if (this.closing) {
      await file.close();
      await rm(path, { force: true });
      throw new Error("知识库正在关闭");
    }
    this.transfers.set(id, {
      id,
      library,
      document,
      name,
      mime,
      size,
      offset: 0,
      file,
      path,
      busy: false,
    });
    return id;
  }
  private transfer(library: string, document: string, id: string) {
    const entry = this.transfers.get(id);
    if (!entry || entry.library !== library || entry.document !== document)
      throw new Error("附件上传已失效，请重新选择文件");
    return entry;
  }
  async append(
    library: string,
    document: string,
    id: string,
    offset: number,
    data: string,
  ) {
    const entry = this.transfer(library, document, id);
    if (
      entry.busy ||
      offset !== entry.offset ||
      !data ||
      data.length > Math.ceil(MAX_TRANSFER_BYTES / 3) * 4 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
        data,
      )
    )
      throw new Error("附件上传中断，请重试");
    const bytes = Buffer.from(data, "base64");
    if (!bytes.length || entry.offset + bytes.length > entry.size)
      throw new Error("附件长度不正确，请重试");
    entry.busy = true;
    try {
      await entry.file.writeFile(bytes);
      entry.offset += bytes.length;
      return entry.offset;
    } finally {
      entry.busy = false;
      if (this.closing) await this.cancel(library, document, id);
    }
  }
  async finish(library: string, document: string, id: string): Promise<Asset> {
    const entry = this.transfer(library, document, id);
    if (entry.busy || entry.offset !== entry.size)
      throw new Error("附件尚未上传完成");
    entry.busy = true;
    const asset = { id, name: entry.name, mime: entry.mime, size: entry.size };
    try {
      await entry.file.sync();
      await entry.file.close();
      await rename(entry.path, this.file(library, document, id, ".bin"));
      await writeFile(
        this.file(library, document, id, ".json"),
        JSON.stringify(asset),
        { flag: "wx" },
      );
      return asset;
    } catch (error) {
      await entry.file.close().catch(() => {});
      await Promise.all(
        [
          entry.path,
          this.file(library, document, id, ".bin"),
          this.file(library, document, id, ".json"),
        ].map((path) => rm(path, { force: true })),
      );
      throw error;
    } finally {
      this.transfers.delete(id);
    }
  }
  async cancel(library: string, document: string, id: string) {
    const entry = this.transfer(library, document, id);
    if (entry.busy) throw new Error("附件仍在上传，请稍后重试");
    this.transfers.delete(id);
    await entry.file.close();
    await rm(entry.path, { force: true });
  }
  async read(library: string, document: string, id: string, offset: number) {
    const asset = JSON.parse(
      await readFile(this.file(library, document, id, ".json"), "utf8"),
    ) as Asset;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= asset.size)
      throw new Error("附件读取位置无效");
    const file = await open(this.file(library, document, id, ".bin"), "r");
    try {
      const buffer = Buffer.alloc(
        Math.min(MAX_TRANSFER_BYTES, asset.size - offset),
      );
      const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
      if (!bytesRead) throw new Error("附件读取不完整");
      return {
        ...asset,
        offset,
        data: buffer.subarray(0, bytesRead).toString("base64"),
        done: offset + bytesRead === asset.size,
      };
    } finally {
      await file.close();
    }
  }
  async copy(
    sourceLibrary: string,
    sourceDocument: string,
    library: string,
    document: string,
  ) {
    const source = this.directory(sourceLibrary, sourceDocument);
    try {
      await stat(source);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    await cp(source, this.directory(library, document), {
      recursive: true,
      force: false,
      errorOnExist: true,
      filter: (path) => !path.endsWith(".part"),
    });
  }
  async remove(library: string, document: string) {
    for (const transfer of [...this.transfers.values()])
      if (transfer.library === library && transfer.document === document)
        await this.cancel(library, document, transfer.id);
    const target = resolve(this.directory(library, document)),
      inside = relative(resolve(this.root), target);
    if (isAbsolute(inside) || inside.startsWith("..") || !inside)
      throw new Error("附件目录无效");
    await rm(target, { recursive: true, force: true });
  }
  async close() {
    this.closing = true;
    await Promise.all(
      [...this.transfers.values()]
        .filter((entry) => !entry.busy)
        .map((entry) => this.cancel(entry.library, entry.document, entry.id)),
    );
  }
}
