import { randomUUID } from "node:crypto";
import { mkdir, writeFile, readFile, stat, open, rm } from "node:fs/promises";
import { basename, join, relative, resolve } from "node:path";
import type { Attachment, ToolImage } from "@modera/contracts";
import { readJson, writeJson } from "../infrastructure/atomic-json";

export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const types: Record<string, string> = {
  zip: "application/zip",
  md: "text/markdown",
  json: "application/json",
  txt: "text/plain",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  pdf: "application/pdf",
};
export class AttachmentService {
  constructor(private readonly root: string) {}
  async remove(ids: readonly string[]): Promise<void> {
    for (const id of ids) {
      if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error("Invalid attachment ID");
      const directory = resolve(this.root, id);
      if (relative(resolve(this.root), directory) !== id)
        throw new Error("Invalid attachment path");
      await rm(directory, { recursive: true, force: true });
    }
  }
  async upload(
    name: string,
    bytes: Uint8Array,
    previewText?: string,
  ): Promise<Attachment> {
    if (!name || name.length > 255 || /[\\/\x00-\x1f]/.test(name))
      throw new Error("Invalid attachment filename");
    if (bytes.byteLength > MAX_ATTACHMENT_BYTES)
      throw new Error("Attachment exceeds 25 MB");
    const attachment = {
      id: randomUUID(),
      name,
      size: bytes.byteLength,
      ...(previewText ? { previewText: previewText.trim().slice(0, 120) } : {}),
      mimeType:
        types[name.split(".").pop()!.toLowerCase()] ??
        "application/octet-stream",
    };
    const directory = join(this.root, attachment.id);
    await mkdir(directory, { recursive: true });
    try {
      await writeFile(join(directory, "data"), bytes, { flag: "wx" });
      await writeJson(join(directory, "metadata.json"), attachment);
      return attachment;
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
  }
  async importFile(path: string): Promise<Attachment> {
    const file = await open(path, "r");
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > MAX_ATTACHMENT_BYTES)
        throw new Error("Choose a file of at most 25 MB");
      const buffer = Buffer.alloc(info.size + 1);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      if (bytesRead > info.size)
        throw new Error("Attachment changed while reading");
      return this.upload(basename(path), buffer.subarray(0, bytesRead));
    } finally {
      await file.close();
    }
  }
  async clone(id: string): Promise<Attachment> {
    const original = await this.get(id);
    const file = await open(original.path, "r");
    try {
      const buffer = Buffer.alloc(original.size + 1);
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesRead } = await file.read(
          buffer,
          offset,
          buffer.length - offset,
          offset,
        );
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (offset !== original.size)
        throw new Error("Attachment changed while cloning");
      return this.upload(
        original.name,
        buffer.subarray(0, offset),
        original.previewText,
      );
    } finally {
      await file.close();
    }
  }
  async get(id: string): Promise<Attachment & { path: string }> {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error("Invalid attachment ID");
    const directory = join(this.root, id);
    const metadata = await readJson<Attachment | null>(
      join(directory, "metadata.json"),
      null,
    );
    if (!metadata || metadata.id !== id)
      throw new Error("Attachment unavailable");
    const path = join(directory, "data");
    const info = await stat(path);
    if (
      !info.isFile() ||
      info.size !== metadata.size ||
      info.size > MAX_ATTACHMENT_BYTES
    )
      throw new Error("Attachment data changed");
    return { ...metadata, path };
  }
  async resolve(ids: readonly string[] = []): Promise<Attachment[]> {
    if (ids.length > 8 || new Set(ids).size !== ids.length)
      throw new Error("Choose at most 8 different attachments");
    return Promise.all(
      ids.map(async (id) => {
        const { path: _path, ...metadata } = await this.get(id);
        return metadata;
      }),
    );
  }
  async image(id: string): Promise<ToolImage> {
    const file = await this.get(id);
    if (file.mimeType !== "image/png" && file.mimeType !== "image/jpeg")
      throw new Error("仅支持直接发送 PNG/JPEG 图片；请转换图片格式后重试");
    return {
      mimeType: file.mimeType,
      data: (await readFile(file.path)).toString("base64"),
    };
  }
  async read(id: string, offset = 0): Promise<unknown> {
    const item = await this.get(id);
    if (item.mimeType.startsWith("image/"))
      throw new Error(
        "图片不能作为文本附件读取；请直接查看消息中提供的图像内容",
      );
    const file = await open(item.path, "r");
    try {
      const buffer = Buffer.alloc(16_000);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
      return {
        ...item,
        content: buffer.subarray(0, bytesRead).toString("utf8"),
        offset,
        nextOffset: offset + bytesRead < item.size ? offset + bytesRead : null,
      };
    } finally {
      await file.close();
    }
  }
}
