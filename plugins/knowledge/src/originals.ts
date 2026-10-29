import { createHash, randomUUID, type Hash } from "node:crypto";
import {
  copyFile,
  mkdir,
  open,
  rename,
  unlink,
  type FileHandle,
} from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";
import { KnowledgeStore, MAX_DOCUMENT_CHARS } from "./store.ts";

export const MAX_ORIGINAL_BYTES = 40 * 1024 * 1024;
export const MAX_TRANSFER_BYTES = 384 * 1024;
type Transfer = {
  project: string;
  name: string;
  mime: string;
  size: number;
  written: number;
  path: string;
  file: FileHandle;
  hash: Hash;
  busy: boolean;
};

/** Receives user-selected files in bounded chunks and keeps the original beside project documents. */
export class OriginalStore {
  private readonly transfers = new Map<string, Transfer>();
  private readonly starting = new Set<string>();
  private closing = false;
  constructor(
    private readonly root: string,
    private readonly documents: KnowledgeStore,
  ) {}
  private projectPath(project: string) {
    return join(
      this.root,
      "projects",
      createHash("sha256").update(project).digest("hex"),
    );
  }
  private originalPath(project: string, id: string) {
    return join(this.projectPath(project), "originals", `${id}.bin`);
  }
  async begin(project: string, name: string, mime: string, size: number) {
    if (this.closing) throw new Error("知识库正在关闭");
    if (
      !name.trim() ||
      name.length > 255 ||
      /[\\/\x00-\x1f]/u.test(name) ||
      mime.length > 160 ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      size > MAX_ORIGINAL_BYTES
    )
      throw new Error("文件名称或大小无效，请选择不超过 40 MiB 的文件");
    if (
      this.starting.has(project) ||
      [...this.transfers.values()].some((entry) => entry.project === project)
    )
      throw new Error("此知识库已有文件正在导入，请等待完成后重试");
    this.starting.add(project);
    try {
      const token = randomUUID();
      const directory = join(this.projectPath(project), "uploads");
      await mkdir(directory, { recursive: true });
      const path = join(directory, `${token}.part`);
      const file = await open(path, "wx");
      if (this.closing) {
        await file.close();
        await unlink(path).catch(() => {});
        throw new Error("知识库正在关闭");
      }
      this.transfers.set(token, {
        project,
        name,
        mime,
        size,
        written: 0,
        path,
        file,
        hash: createHash("sha256"),
        busy: false,
      });
      return token;
    } finally {
      this.starting.delete(project);
    }
  }
  private transfer(project: string, token: string) {
    const entry = this.transfers.get(token);
    if (!entry || entry.project !== project)
      throw new Error("文件上传已失效，请重新选择文件");
    return entry;
  }
  async append(
    project: string,
    token: string,
    offset: number,
    encoded: string,
  ) {
    const entry = this.transfer(project, token);
    if (
      entry.busy ||
      offset !== entry.written ||
      !encoded ||
      encoded.length > Math.ceil(MAX_TRANSFER_BYTES / 3) * 4 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(
        encoded,
      )
    )
      throw new Error("文件上传中断，请重新选择文件");
    const bytes = Buffer.from(encoded, "base64");
    if (
      !bytes.length ||
      bytes.length > MAX_TRANSFER_BYTES ||
      entry.written + bytes.length > entry.size
    )
      throw new Error("文件上传长度不正确，请重新选择文件");
    entry.busy = true;
    try {
      await entry.file.writeFile(bytes);
      entry.hash.update(bytes);
      entry.written += bytes.length;
      return entry.written;
    } finally {
      entry.busy = false;
      if (this.closing) await this.cancel(project, token).catch(() => {});
    }
  }
  async cancel(project: string, token: string) {
    const entry = this.transfer(project, token);
    if (entry.busy) throw new Error("文件仍在上传，请稍后重试");
    this.transfers.delete(token);
    await entry.file.close();
    await unlink(entry.path).catch(() => {});
  }
  async process<T>(
    project: string,
    token: string,
    processor: (path: string, name: string) => Promise<T>,
  ) {
    const entry = this.transfer(project, token);
    if (entry.busy || entry.written !== entry.size)
      throw new Error("文件尚未上传完成");
    entry.busy = true;
    try {
      await entry.file.sync();
      return await processor(entry.path, entry.name);
    } finally {
      entry.busy = false;
      if (this.closing) await this.cancel(project, token).catch(() => {});
    }
  }
  async finish(
    project: string,
    token: string,
    title: string,
    content: string,
    sections: { label: string; line: number }[],
  ) {
    const entry = this.transfer(project, token);
    const lines = content.split("\n").length;
    if (
      entry.busy ||
      entry.written !== entry.size ||
      content.length > MAX_DOCUMENT_CHARS ||
      (!content.trim() && sections.length > 0) ||
      sections.length > 2000 ||
      sections.some(
        (section, index) =>
          !section ||
          typeof section.label !== "string" ||
          !section.label.trim() ||
          section.label.length > 160 ||
          !Number.isSafeInteger(section.line) ||
          section.line < 1 ||
          section.line > lines ||
          (index > 0 && section.line <= sections[index - 1]!.line),
      )
    )
      throw new Error("文件内容无法导入，请检查文件或拆分后重试");
    this.transfers.delete(token);
    await entry.file.close();
    const sha256 = entry.hash.digest("hex");
    const id = randomUUID();
    const destination = this.originalPath(project, id);
    try {
      await mkdir(join(this.projectPath(project), "originals"), {
        recursive: true,
      });
      await rename(entry.path, destination);
      return await this.documents.create(
        project,
        title,
        content,
        undefined,
        {
          original: {
            filename: entry.name,
            mime: entry.mime,
            size: entry.size,
            sha256,
          },
          sourceSections: sections,
        },
        id,
      );
    } catch (error) {
      await unlink(entry.path).catch(() => {});
      await unlink(destination).catch(() => {});
      throw error;
    }
  }
  async read(project: string, id: string, offset: number) {
    const document = await this.documents.get(project, id);
    if (
      !document?.original ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      (offset >= document.original.size &&
        !(offset === 0 && document.original.size === 0))
    )
      throw new Error("原文件不可用，请重新导入");
    if (document.original.size === 0)
      return { offset: 0, data: "", done: true };
    const file = await open(this.originalPath(project, id), "r");
    try {
      const buffer = Buffer.alloc(
        Math.min(MAX_TRANSFER_BYTES, document.original.size - offset),
      );
      const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
      if (!bytesRead) throw new Error("原文件读取不完整");
      return {
        offset,
        data: buffer.subarray(0, bytesRead).toString("base64"),
        done: offset + bytesRead >= document.original.size,
      };
    } finally {
      await file.close();
    }
  }
  async copy(sourceProject: string, targetProject: string, id: string) {
    const document = await this.documents.get(sourceProject, id);
    if (!document) throw new Error("文档不存在，请重新打开后重试");
    const nextId = randomUUID();
    const destination = this.originalPath(targetProject, nextId);
    if (document.original) {
      await mkdir(join(this.projectPath(targetProject), "originals"), {
        recursive: true,
      });
      await copyFile(
        this.originalPath(sourceProject, id),
        destination,
        constants.COPYFILE_EXCL,
      );
    }
    try {
      return await this.documents.create(
        targetProject,
        document.title,
        document.content,
        document.blocks,
        {
          ...(document.original ? { original: document.original } : {}),
          ...(document.sourceSections
            ? { sourceSections: document.sourceSections }
            : {}),
        },
        nextId,
      );
    } catch (error) {
      if (document.original) await unlink(destination).catch(() => {});
      throw error;
    }
  }
  async remove(project: string, id: string) {
    await unlink(this.originalPath(project, id)).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      },
    );
  }
  async close() {
    this.closing = true;
    await Promise.all(
      [...this.transfers]
        .filter(([, entry]) => !entry.busy)
        .map(([token, entry]) => this.cancel(entry.project, token)),
    );
  }
}
