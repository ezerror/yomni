import { randomUUID } from "node:crypto";
import { mkdir, writeFile, stat, open, rm } from "node:fs/promises";
import { basename, join, relative, resolve } from "node:path";
import type {
  Attachment,
  AttachmentExtraction,
  BrowserAnnotationMetadata,
  CodeReviewAnnotation,
  ToolImage,
} from "@yomni/contracts";
import {
  attachmentTextRevision,
  extractAttachmentText,
} from "./attachment-text";
import { readJson, writeJson } from "./atomic-json";
import { readExactFile } from "./read-exact-file";
import { detectAttachmentMime } from "./attachment-format";
import type { AttachmentTextPage, AttachmentUpload } from "@yomni/contracts/attachments";
import { attachmentSchema } from "./attachment-schema";

export type AttachmentExtractor = (
  metadata: Attachment,
  bytes: Buffer,
  signal?: AbortSignal,
) => Promise<AttachmentExtraction>;
export interface AttachmentExtractionOverride {
  extract: AttachmentExtractor;
  cache: boolean;
}
export interface MaterialScope {
  owner: string;
  projectId?: string | undefined;
}
export class AttachmentService {
  private extracted = new Map<string, AttachmentExtraction>();
  clearCache(): void {
    this.extracted.clear();
  }
  constructor(
    private readonly root: string,
    private readonly extractor: (
      metadata: Attachment,
      bytes: Buffer,
      signal?: AbortSignal,
    ) => Promise<AttachmentExtraction> = extractAttachmentText,
  ) {}
  async uploadMany(
    files: readonly AttachmentUpload[],
  ): Promise<Attachment[]> {
    return this.collectBatch(files, (file) =>
      this.upload(
        file.name,
        file.bytes,
        file.previewText,
        file.browserAnnotation,
        file.mimeType,
        file.codeReviewAnnotation,
      ),
    );
  }

  async uploadMaterials(
    scope: MaterialScope,
    files: readonly { name: string; bytes: Uint8Array }[],
  ): Promise<Attachment[]> {
    this.validateMaterialScope(scope);
    return this.collectBatch(files, async (file) => {
      const attachment = await this.upload(file.name, file.bytes);
      try {
        await writeJson(
          join(this.root, attachment.id, "material-source.json"),
          {
            version: 1,
            owner: scope.owner,
            projectId: scope.projectId ?? null,
          },
        );
        return attachment;
      } catch (cause) {
        await this.remove([attachment.id]);
        throw cause;
      }
    });
  }
  async resolveMaterials(
    scope: MaterialScope,
    ids: readonly string[],
  ): Promise<Attachment[]> {
    this.validateMaterialScope(scope);
    if (new Set(ids).size !== ids.length)
      throw new Error("Choose different materials");
    return Promise.all(
      ids.map(async (id) => {
        const { path: _path, ...metadata } = await this.get(id);
        const source = await readJson<{
          version: number;
          owner: string;
          projectId: string | null;
        } | null>(join(this.root, id, "material-source.json"), null);
        if (
          source?.version !== 1 ||
          source.owner !== scope.owner ||
          source.projectId !== (scope.projectId ?? null)
        )
          throw new Error("Material outside source scope");
        return metadata;
      }),
    );
  }
  async extractMaterial(
    scope: MaterialScope,
    id: string,
    signal?: AbortSignal,
  ): Promise<AttachmentExtraction> {
    await this.resolveMaterials(scope, [id]);
    const result = await this.extract(id, signal);
    await this.resolveMaterials(scope, [id]);
    return result;
  }
  private validateMaterialScope(scope: MaterialScope): void {
    if (
      ![
        scope.owner,
        ...(scope.projectId === undefined ? [] : [scope.projectId]),
      ].every(
        (value) =>
          typeof value === "string" &&
          value.length > 0 &&
          value.length <= 200 &&
          !/[\x00-\x1f]/.test(value),
      )
    )
      throw new Error("Invalid material scope");
  }

  async importFiles(paths: readonly string[]): Promise<Attachment[]> {
    return this.collectBatch(paths, (path) => this.importFile(path));
  }

  private async collectBatch<T>(
    items: readonly T[],
    create: (item: T) => Promise<Attachment>,
  ): Promise<Attachment[]> {
    const uploaded: Attachment[] = [];
    try {
      for (const item of items) uploaded.push(await create(item));
      return uploaded;
    } catch (error) {
      try {
        await this.remove(uploaded.map((item) => item.id));
      } catch (cleanupError) {
        console.warn("[Attachment batch rollback]", cleanupError);
      }
      throw error;
    }
  }
  async remove(ids: readonly string[]): Promise<void> {
    for (const id of ids) {
      if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error("Invalid attachment ID");
      const directory = resolve(this.root, id);
      if (relative(resolve(this.root), directory) !== id)
        throw new Error("Invalid attachment path");
      await rm(directory, { recursive: true, force: true });
      for (const key of this.extracted.keys())
        if (key.startsWith(`${id}:`)) this.extracted.delete(key);
    }
  }
  async upload(
    name: string,
    bytes: Uint8Array,
    previewText?: string,
    browserAnnotation?: BrowserAnnotationMetadata,
    mimeType?: string,
    codeReviewAnnotation?: CodeReviewAnnotation,
  ): Promise<Attachment> {
    if (!name || name.length > 255 || /[\\/\x00-\x1f]/.test(name))
      throw new Error("Invalid attachment filename");
    const attachment = {
      id: randomUUID(),
      name,
      size: bytes.byteLength,
      ...(previewText ? { previewText: previewText.trim().slice(0, 120) } : {}),
      ...(browserAnnotation ? { browserAnnotation } : {}),
      ...(codeReviewAnnotation ? { codeReviewAnnotation } : {}),
      mimeType: await detectAttachmentMime(name, bytes, mimeType),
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
      if (!info.isFile()) throw new Error("Choose a file");
      const buffer = await readExactFile(
        file,
        info.size,
        "Attachment changed while reading",
      );
      return this.upload(basename(path), buffer);
    } finally {
      await file.close();
    }
  }
  async clone(id: string): Promise<Attachment> {
    const original = await this.get(id);
    const file = await open(original.path, "r");
    try {
      const buffer = await readExactFile(
        file,
        original.size,
        "Attachment changed while cloning",
      );
      return this.upload(
        original.name,
        buffer,
        original.previewText,
        original.browserAnnotation,
        original.mimeType,
        original.codeReviewAnnotation,
      );
    } finally {
      await file.close();
    }
  }
  async get(id: string): Promise<Attachment & { path: string }> {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error("Invalid attachment ID");
    const directory = join(this.root, id);
    const saved = await readJson<unknown>(
      join(directory, "metadata.json"),
      null,
    );
    const parsed = attachmentSchema.safeParse(saved);
    if (!parsed.success || parsed.data.id !== id)
      throw new Error("Attachment unavailable");
    const metadata = parsed.data as Attachment;
    const path = join(directory, "data");
    const info = await stat(path);
    if (!info.isFile() || info.size !== metadata.size)
      throw new Error("Attachment data changed");
    return { ...metadata, path };
  }
  async resolve(ids: readonly string[] = []): Promise<Attachment[]> {
    if (new Set(ids).size !== ids.length)
      throw new Error("Choose different attachments");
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
    const handle = await open(file.path, "r");
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size !== file.size)
        throw new Error("Attachment data changed");
      const bytes = await readExactFile(
        handle,
        file.size,
        "Attachment changed while reading image",
      );
      return { mimeType: file.mimeType, data: bytes.toString("base64") };
    } finally {
      await handle.close();
    }
  }
  async bytes(
    id: string,
  ): Promise<import("@yomni/contracts/attachments").AttachmentBytes> {
    const file = await this.get(id);
    const handle = await open(file.path, "r");
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size !== file.size)
        throw new Error("Attachment data changed");
      const bytes = await readExactFile(
        handle,
        file.size,
        "Attachment changed while reading",
      );
      return { bytes: new Uint8Array(bytes), mimeType: file.mimeType };
    } finally {
      await handle.close();
    }
  }
  async extract(
    id: string,
    signal?: AbortSignal,
    override?: AttachmentExtractionOverride,
  ): Promise<AttachmentExtraction> {
    signal?.throwIfAborted();
    const { path, ...metadata } = await this.get(id);
    const file = await open(path, "r");
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size !== metadata.size)
        throw new Error("Attachment data changed");
      const bytes = await readExactFile(
        file,
        metadata.size,
        "Attachment changed while extracting text",
      );
      const revision = attachmentTextRevision(bytes);
      const key = `${id}:${metadata.mimeType}:${revision}`;
      const cache = override?.cache ?? true;
      let result = cache ? this.extracted.get(key) : undefined;
      this.extracted.delete(key);
      signal?.throwIfAborted();
      if (!result) {
        result = await (override?.extract ?? this.extractor)(
          metadata,
          bytes,
          signal,
        );
        signal?.throwIfAborted();
        if (override) {
          const current = await readExactFile(
            file,
            metadata.size,
            "Attachment data changed while parsing",
          );
          if (attachmentTextRevision(current) !== revision)
            throw new Error(
              "Attachment changed while parsing; read the attachment again",
            );
        }
      }
      signal?.throwIfAborted();
      if (cache) this.extracted.set(key, result);
      while (this.extracted.size > 4)
        this.extracted.delete(this.extracted.keys().next().value!);
      return structuredClone({ ...result, attachment: metadata });
    } finally {
      await file.close();
    }
  }
  async read(
    id: string,
    offset = 0,
    signal?: AbortSignal,
    override?: AttachmentExtractionOverride,
  ): Promise<AttachmentTextPage> {
    if (!Number.isSafeInteger(offset) || offset < 0)
      throw new Error("Invalid attachment text offset");
    const { path: _path, ...item } = await this.get(id);
    if (item.mimeType.startsWith("image/"))
      throw new Error(
        "图片不能作为文本附件读取；请直接查看消息中提供的图像内容",
      );
    const result = await this.extract(id, signal, override);
    if (
      offset > 0 &&
      /[\uDC00-\uDFFF]/.test(result.text[offset] ?? "") &&
      /[\uD800-\uDBFF]/.test(result.text[offset - 1]!)
    )
      throw new Error("Attachment offset splits a Unicode character");
    let end = Math.min(offset + 16_000, result.text.length);
    if (
      end > offset &&
      /[\uD800-\uDBFF]/.test(result.text[end - 1]!) &&
      /[\uDC00-\uDFFF]/.test(result.text[end] ?? "")
    )
      end--;
    return {
      ...item,
      content: result.text.slice(offset, end),
      offset,
      offsetUnit: "utf16-code-units",
      nextOffset: end < result.text.length ? end : null,
      revision: result.revision,
      format: result.format,
      truncated: result.truncated,
      ...(result.pages !== undefined ? { pages: result.pages } : {}),
      ...(result.durationSeconds !== undefined
        ? { durationSeconds: result.durationSeconds }
        : {}),
      warnings: result.warnings,
    };
  }
}
