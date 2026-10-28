import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { BLOCK_FORMAT_VERSION, blocksToMarkdown, validateBlocks, type KnowledgeBlock } from "./blocks.ts";

export const MAX_DOCUMENT_CHARS = 180_000;
export const MAX_DOCUMENTS = 200;

export interface KnowledgeDocument {
  id: string;
  project: string;
  title: string;
  content: string;
  blocks?: KnowledgeBlock[];
  blockFormatVersion?: number;
  version: number;
  createdAt: string;
  updatedAt: string;
  folderId?: string;
  original?: { filename: string; mime: string; size: number; sha256: string };
  sourceSections?: { label: string; line: number }[];
}

const validId = (id: string) => /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(id);
const projectDirectory = (root: string, project: string) =>
  join(root, "projects", createHash("sha256").update(project).digest("hex"), "documents");

/** The document files are authoritative. Search data is derived at query time. */
export class KnowledgeStore {
  private readonly cache = new Map<string, Map<string, KnowledgeDocument>>();
  private writes: Promise<unknown> = Promise.resolve();

  constructor(readonly root: string) {}

  async removeLibrary(library: string) {
    return this.lock(async () => {
      const target = resolve(dirname(projectDirectory(this.root, library)));
      if (dirname(target) !== resolve(this.root, "projects")) throw new Error("知识库存储目录无效");
      this.cache.delete(library);
      await rm(target, { recursive: true, force: true });
    });
  }

  private lock<T>(work: () => Promise<T>): Promise<T> {
    const next = this.writes.catch(() => {}).then(work);
    this.writes = next;
    return next;
  }

  async list(project: string): Promise<KnowledgeDocument[]> {
    let documents = this.cache.get(project);
    if (!documents) {
      documents = new Map();
      const directory = projectDirectory(this.root, project);
      let files: string[];
      try {
        files = (await readdir(directory)).filter((name) => validId(name.replace(/\.json$/, "")) && name.endsWith(".json"));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        files = [];
      }
      for (const name of files) {
        const document = JSON.parse(await readFile(join(directory, name), "utf8")) as KnowledgeDocument;
        if (document.project === project && document.id === name.slice(0, -5))
          documents.set(document.id, document);
      }
      this.cache.set(project, documents);
    }
    return [...documents.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async get(project: string, id: string) {
    return (await this.list(project)).find((document) => document.id === id);
  }

  async create(project: string, title = "未命名文档", content = "", blocks?: unknown, source?: Pick<KnowledgeDocument, "original" | "sourceSections">, id = randomUUID()) {
    return this.lock(async () => {
      const validated = blocks === undefined ? undefined : validateBlocks(blocks);
      if (validated) content = blocksToMarkdown(validated);
      const documents = await this.list(project);
      if (!validId(id) || documents.some((document) => document.id === id)) throw new Error("文档标识无效");
      if (documents.length >= MAX_DOCUMENTS) throw new Error("此知识库已达到文档数量上限");
      const cleanTitle = title.trim().slice(0, 160) || "未命名文档";
      if (content.length > MAX_DOCUMENT_CHARS) throw new Error("文档内容过长");
      const now = new Date().toISOString();
      const document: KnowledgeDocument = {
        id, project, title: cleanTitle, content,
        version: 1, createdAt: now, updatedAt: now,
        ...(source?.original ? { original: source.original } : {}),
        ...(source?.sourceSections ? { sourceSections: source.sourceSections } : {}),
      };
      if (validated) {
        document.blocks = validated;
        document.blockFormatVersion = BLOCK_FORMAT_VERSION;
      }
      await this.persist(document);
      this.cache.get(project)!.set(document.id, document);
      return document;
    });
  }

  async save(project: string, id: string, version: number, title: string, content: string, blocks?: unknown) {
    return this.lock(async () => {
      if (!validId(id)) throw new Error("文档不存在");
      const validated = blocks === undefined ? undefined : validateBlocks(blocks);
      if (validated) content = blocksToMarkdown(validated);
      if (content.length > MAX_DOCUMENT_CHARS) throw new Error("文档内容过长");
      const current = await this.readCurrent(project, id);
      if (!current) throw new Error("文档不存在");
      if (current.version !== version) throw new Error("文档已在其他位置修改，请重新加载后再保存");
      const next: KnowledgeDocument = {
        ...current,
        title: title.trim().slice(0, 160) || "未命名文档",
        content,
        version: version + 1,
        updatedAt: new Date().toISOString(),
      };
      if (content !== current.content) delete next.sourceSections;
      if (validated) {
        next.blocks = validated;
        next.blockFormatVersion = BLOCK_FORMAT_VERSION;
      } else {
        delete next.blocks;
        delete next.blockFormatVersion;
      }
      await this.persist(next);
      this.cache.get(project)!.set(id, next);
      return next;
    });
  }

  async remove(project: string, id: string, version: number) {
    return this.lock(async () => {
      if (!validId(id)) throw new Error("文档不存在");
      const current = await this.readCurrent(project, id);
      if (!current) throw new Error("文档不存在");
      if (current.version !== version) throw new Error("文档已在其他位置修改，请重新加载后再删除");
      await unlink(join(projectDirectory(this.root, project), `${id}.json`));
      this.cache.get(project)!.delete(id);
    });
  }

  async move(project: string, id: string, version: number, folderId?: string) {
    return this.lock(async () => {
      if (!validId(id)) throw new Error("文档不存在");
      const current = await this.readCurrent(project, id);
      if (!current) throw new Error("文档不存在");
      if (current.version !== version) throw new Error("文档已在其他位置修改，请重新加载后再保存");
      const next = { ...current, version: version + 1, updatedAt: new Date().toISOString() };
      if (folderId) next.folderId = folderId;
      else delete next.folderId;
      await this.persist(next);
      this.cache.get(project)!.set(id, next);
      return next;
    });
  }

  private async readCurrent(project: string, id: string) {
    try {
      const document = JSON.parse(
        await readFile(join(projectDirectory(this.root, project), `${id}.json`), "utf8"),
      ) as KnowledgeDocument;
      return document.project === project && document.id === id ? document : undefined;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  private async persist(document: KnowledgeDocument) {
    const directory = projectDirectory(this.root, document.project);
    await mkdir(directory, { recursive: true });
    const path = join(directory, `${document.id}.json`);
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(document), "utf8");
      await rename(temporary, path);
    } catch (error) {
      await unlink(temporary).catch(() => {});
      throw error;
    }
  }
}
