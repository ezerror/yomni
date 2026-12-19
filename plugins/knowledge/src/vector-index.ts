import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { knowledgeChunks, searchKnowledge, type KnowledgeMatch } from "./search.ts";
import type { KnowledgeDocument, KnowledgeStore } from "./store.ts";
import type { DocumentIndexProgress, IndexStatus, VectorSnapshot } from "./index-status.ts";

export interface Embeddings {
  listEmbeddings(): Promise<readonly { id: string; label: string; provider: string }[]>;
  embed(model: string, texts: readonly string[]): Promise<readonly (readonly number[])[]>;
}
type Chunk = ReturnType<typeof knowledgeChunks>[number] & { vector: readonly number[] };
type Entry = { version: number; chunks: Chunk[] };
type State = { model: string; documents: Record<string, Entry> };
type Runtime = { state: State; status: IndexStatus; error?: string; searchError?: string; revision: number; running?: Promise<void>; activeDocument?: string; failures: Record<string, number>; progress: Record<string, DocumentIndexProgress & { version: number }> };

function indexingError(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ENOSPC") return "存储空间不足，请释放空间后重试。";
  if (code === "EACCES" || code === "EPERM") return "无法写入索引，请检查资料目录权限后重试。";
  const message = error instanceof Error ? error.message : "";
  if (/401|403|unauthori|api.?key|凭证/i.test(message)) return "模型认证失败，请检查凭证后重试。";
  if (/timeout|timed out|超时/i.test(message)) return "模型请求超时，请检查连接后重试。";
  if (/返回结果无效|维度/.test(message)) return "模型返回的向量无效，请检查模型配置后重试。";
  return "索引未完成，请检查向量模型连接后重试。";
}

/** Derived project index; authoritative documents stay in KnowledgeStore. */
export class VectorIndex {
  private readonly projects = new Map<string, Promise<Runtime>>();
  private readonly writes = new Map<string, Promise<void>>();
  constructor(private readonly root: string, private readonly store: KnowledgeStore,
    private readonly models: Embeddings | undefined, private readonly changed: () => void) {}

  private path(project: string) {
    return join(this.root, "indexes", `${createHash("sha256").update(project).digest("hex")}.json`);
  }
  async forget(project: string) {
    const runtime = await this.load(project);
    runtime.revision++;
    runtime.state = { model: "", documents: {} };
    await this.writes.get(project)?.catch(() => {});
    this.projects.delete(project);
    await unlink(this.path(project)).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
  }
  private load(project: string): Promise<Runtime> {
    let pending = this.projects.get(project);
    if (!pending) {
      pending = (async () => {
        let state: State = { model: "", documents: {} };
        try {
          const parsed = JSON.parse(await readFile(this.path(project), "utf8")) as State;
          if (typeof parsed.model === "string" && parsed.documents && typeof parsed.documents === "object") state = parsed;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
        }
        return { state, status: state.model ? "pending" : "disabled", revision: 0, failures: {}, progress: {} };
      })();
      this.projects.set(project, pending);
    }
    return pending;
  }
  private persist(project: string, state: State) {
    const serialized = JSON.stringify(state);
    const operation = (this.writes.get(project) ?? Promise.resolve()).catch(() => {}).then(async () => {
      const path = this.path(project);
      await mkdir(join(this.root, "indexes"), { recursive: true });
      const temporary = `${path}.${randomUUID()}.tmp`;
      try { await writeFile(temporary, serialized, "utf8"); await rename(temporary, path); }
      catch (error) { await unlink(temporary).catch(() => {}); throw error; }
    });
    this.writes.set(project, operation);
    return operation;
  }
  async configure(project: string, model: string) {
    if (model && !(await this.models?.listEmbeddings())?.some((item) => item.id === model))
      throw new Error("向量模型不可用，请在模型设置中启用");
    const runtime = await this.load(project);
    runtime.revision++;
    runtime.state = { model, documents: {} };
    runtime.failures = {};
    runtime.progress = {};
    delete runtime.activeDocument;
    runtime.status = model ? "pending" : "disabled";
    delete runtime.error;
    delete runtime.searchError;
    await this.persist(project, runtime.state);
    this.changed();
    if (model) void this.schedule(project);
  }
  // Stores replace a document on write. Retain only a count for its lifetime,
  // not a second copy of its text on every progress notification.
  private readonly chunkCounts = new WeakMap<KnowledgeDocument, number>();

  async snapshot(project: string, loaded?: readonly KnowledgeDocument[]): Promise<VectorSnapshot> {
    const runtime = await this.load(project);
    const available = await this.models?.listEmbeddings().catch(() => []) ?? [];
    if (runtime.status === "pending" && !runtime.running) void this.schedule(project);
    const documents = loaded ?? await this.store.list(project);
    const details: Record<string, DocumentIndexProgress> = {};
    const counts: Record<IndexStatus, number> = { disabled: 0, pending: 0, indexing: 0, ready: 0, failed: 0, empty: 0 };
    for (const document of documents) {
      let total = this.chunkCounts.get(document);
      if (total === undefined) {
        total = knowledgeChunks(document).length;
        this.chunkCounts.set(document, total);
      }
      const cached = runtime.state.documents[document.id];
      const valid = cached?.version === document.version;
      const progress = runtime.progress[document.id];
      const current = progress?.version === document.version ? progress : undefined;
      const status: IndexStatus = !runtime.state.model ? "disabled" : !total ? "empty" : valid && cached.chunks.length ? "ready"
        : runtime.activeDocument === document.id && current ? "indexing"
          : runtime.failures[document.id] === document.version ? "failed" : "pending";
      details[document.id] = {
        status,
        chunkCount: status === "ready" ? cached!.chunks.length : 0,
        completedChunks: status === "ready" ? cached!.chunks.length : status === "disabled" ? 0 : current?.completedChunks ?? 0,
        totalChunks: total,
        ...(status === "indexing" && current?.stage ? { stage: current.stage } : {}),
        ...(status === "failed" ? { error: current?.error ?? "索引未完成，请检查向量模型连接后重试。" } : {}),
      };
      counts[status]++;
    }
    return {
      model: runtime.state.model, modelAvailable: available.some(model => model.id === runtime.state.model),
      status: runtime.state.model && documents.length && counts.empty === documents.length ? "empty" : runtime.status,
      error: runtime.error ?? runtime.searchError, models: available, documents: details,
      documentStatus: Object.fromEntries(Object.entries(details).map(([id, detail]) => [id, detail.status])),
      summary: { total: documents.length, counts,
        completedChunks: Object.values(details).reduce((sum, detail) => sum + detail.completedChunks, 0),
        totalChunks: Object.values(details).reduce((sum, detail) => sum + detail.totalChunks, 0),
        chunkCount: Object.values(details).reduce((sum, detail) => sum + detail.chunkCount, 0),
        activeDocument: runtime.activeDocument,
      },
    };
  }
  async rebuild(project: string) {
    const runtime = await this.load(project);
    if (runtime.state.model) await this.configure(project, runtime.state.model);
  }
  async retryDocument(project: string, id: string) {
    const runtime = await this.load(project);
    const document = await this.store.get(project, id);
    if (!document || !runtime.state.model) throw new Error("文档或向量模型不可用");
    delete runtime.failures[id];
    delete runtime.progress[id];
    void this.schedule(project);
  }
  async retryFailed(project: string) {
    const runtime = await this.load(project);
    runtime.failures = {};
    for (const [id, progress] of Object.entries(runtime.progress)) if (progress.status === "failed") delete runtime.progress[id];
    void this.schedule(project);
  }
  async schedule(project: string) {
    const runtime = await this.load(project);
    runtime.revision++;
    if (!runtime.state.model) return;
    runtime.status = "pending";
    this.changed();
    if (runtime.running) return runtime.running;
    runtime.running = this.process(project, runtime).finally(() => { delete runtime.running; });
    await runtime.running;
  }
  private async process(project: string, runtime: Runtime) {
    while (runtime.state.model) {
      const revision = runtime.revision;
      const model = runtime.state.model;
      runtime.status = "indexing";
      this.changed();
      try {
        if (!this.models) throw new Error("向量模型服务不可用");
        const documents = await this.store.list(project);
        const next: State = { model, documents: {} };
        const failures: Record<string, number> = {};
        for (const document of documents) {
          if (runtime.revision !== revision) break;
          const cached = runtime.state.documents[document.id];
          if (cached?.version === document.version) { next.documents[document.id] = cached; continue; }
          if (runtime.failures[document.id] === document.version) { failures[document.id] = document.version; continue; }
          runtime.activeDocument = document.id;
          delete runtime.failures[document.id];
          const chunks = knowledgeChunks(document);
          const progress: Runtime["progress"][string] = runtime.progress[document.id] = {
            version: document.version, status: "indexing", chunkCount: 0,
            totalChunks: chunks.length, completedChunks: 0, stage: "embedding",
          };
          this.changed();
          try {
            const indexed: Chunk[] = [];
            let dimensions = 0;
            for (let offset = 0; offset < chunks.length; offset += 20) {
              const batch = chunks.slice(offset, offset + 20);
              const vectors = await this.models.embed(model, batch.map((chunk) => chunk.text));
              if (runtime.revision !== revision) break;
              if (vectors.length !== batch.length || vectors.some(vector => {
                if (!dimensions) dimensions = vector?.length ?? 0;
                return !dimensions || vector.length !== dimensions || !vector.every(Number.isFinite) || !vector.some(value => value !== 0);
              })) throw new Error("向量模型返回结果无效");
              indexed.push(...batch.map((chunk, index) => ({ ...chunk, vector: vectors[index]! })));
              progress.completedChunks = indexed.length;
              this.changed();
            }
            if (runtime.revision !== revision) break;
            next.documents[document.id] = { version: document.version, chunks: indexed };
            if (runtime.revision === revision) {
              progress.stage = "persisting";
              this.changed();
              const updated = { model, documents: { ...runtime.state.documents, [document.id]: next.documents[document.id]! } };
              await this.persist(project, updated);
              if (runtime.revision !== revision) break;
              runtime.state = updated;
              progress.status = chunks.length ? "ready" : "empty";
              progress.chunkCount = indexed.length;
            }
          } catch (error) {
            if (runtime.revision !== revision) break;
            delete next.documents[document.id];
            failures[document.id] = document.version;
            runtime.failures[document.id] = document.version;
            progress.status = "failed";
            progress.error = indexingError(error);
          } finally { delete runtime.activeDocument; this.changed(); }
        }
        if (runtime.revision !== revision) continue;
        await this.persist(project, next);
        if (runtime.revision !== revision) continue;
        runtime.state = next;
        runtime.failures = failures;
        runtime.status = Object.keys(failures).length ? "failed" : "ready";
        if (runtime.status === "failed") runtime.error = "部分文档索引未完成，请查看失败项并重试。";
        else delete runtime.error;
        this.changed();
        return;
      } catch {
        if (runtime.revision !== revision) continue;
        for (const document of await this.store.list(project))
          if (runtime.state.documents[document.id]?.version !== document.version) runtime.failures[document.id] = document.version;
        runtime.status = "failed";
        runtime.error = "索引未完成，请检查向量模型连接后重试。";
        this.changed();
        return;
      }
    }
  }
  async search(project: string, documents: readonly KnowledgeDocument[], query: string, limit = 8) {
    const lexical = searchKnowledge(documents, query, 12);
    const runtime = await this.load(project);
    if (!runtime.state.model || !this.models) return lexical.slice(0, limit);
    try {
      const vector = (await this.models.embed(runtime.state.model, [query]))[0];
      delete runtime.searchError;
      if (!vector?.length) return lexical.slice(0, limit);
      const magnitude = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
      const semantic: KnowledgeMatch[] = [];
      for (const document of documents) {
        const entry = runtime.state.documents[document.id];
        if (!entry || entry.version !== document.version) continue;
        for (const chunk of entry.chunks) {
          if (chunk.vector.length !== vector.length) continue;
          const norm = Math.sqrt(chunk.vector.reduce((sum, value) => sum + value * value, 0));
          if (!norm || !magnitude) continue;
          const score = chunk.vector.reduce((sum, value, index) => sum + value * vector[index]!, 0) / (norm * magnitude);
          if (score <= 0) continue;
          semantic.push({ documentId: document.id, title: document.title, line: chunk.line, excerpt: chunk.text.slice(0, 1200), score, semanticScore: Math.round(score * 1000) / 1000, updatedAt: document.updatedAt, ...(chunk.blockId ? { blockId: chunk.blockId } : {}), ...(chunk.sourceLocation ? { sourceLocation: chunk.sourceLocation } : {}) });
        }
      }
      semantic.sort((a, b) => b.score - a.score);
      const fused = new Map<string, KnowledgeMatch>();
      for (const rows of [lexical, semantic.slice(0, 12)]) rows.forEach((row, index) => {
        const key = `${row.documentId}:${row.blockId ?? ""}:${row.line}`;
        const prior = fused.get(key);
        fused.set(key, { ...row, score: (prior?.score ?? 0) + 1 / (60 + index + 1) });
      });
      return [...fused.values()].sort((a, b) => b.score - a.score).slice(0, Math.max(1, Math.min(limit, 12)));
    } catch {
      runtime.searchError = "向量检索未完成，当前显示关键词结果。请检查模型连接后重试。";
      this.changed();
      return lexical.slice(0, limit);
    }
  }
}
