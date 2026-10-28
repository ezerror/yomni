import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { knowledgeChunks, searchKnowledge, type KnowledgeMatch } from "./search.ts";
import type { KnowledgeDocument, KnowledgeStore } from "./store.ts";

export interface Embeddings {
  listEmbeddings(): Promise<readonly { id: string; label: string; provider: string }[]>;
  embed(model: string, texts: readonly string[]): Promise<readonly (readonly number[])[]>;
}
type Chunk = ReturnType<typeof knowledgeChunks>[number] & { vector: readonly number[] };
type Entry = { version: number; chunks: Chunk[] };
type State = { model: string; documents: Record<string, Entry> };
type Status = "disabled" | "pending" | "indexing" | "ready" | "failed";
type Runtime = { state: State; status: Status; error?: string; revision: number; running?: Promise<void>; activeDocument?: string; failures: Record<string, number> };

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
        return { state, status: state.model ? "pending" : "disabled", revision: 0, failures: {} };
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
    delete runtime.activeDocument;
    runtime.status = model ? "pending" : "disabled";
    delete runtime.error;
    await this.persist(project, runtime.state);
    this.changed();
    if (model) void this.schedule(project);
  }
  async snapshot(project: string) {
    const runtime = await this.load(project);
    const available = await this.models?.listEmbeddings().catch(() => []) ?? [];
    if (runtime.status === "pending" && !runtime.running) void this.schedule(project);
    const documents = await this.store.list(project);
    const documentStatus: Record<string, Status> = Object.fromEntries(documents.map((document) => [document.id,
      !runtime.state.model ? "disabled" : runtime.state.documents[document.id]?.version === document.version ? "ready"
        : runtime.activeDocument === document.id ? "indexing"
          : runtime.failures[document.id] === document.version ? "failed" : "pending"] as [string, Status]));
    return { model: runtime.state.model, status: runtime.status, error: runtime.error, models: available, documentStatus };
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
    void this.schedule(project);
  }
  async schedule(project: string) {
    const runtime = await this.load(project);
    runtime.revision++;
    if (!runtime.state.model) return;
    runtime.status = "pending";
    this.changed();
    if (runtime.running) return;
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
          runtime.activeDocument = document.id;
          delete runtime.failures[document.id];
          this.changed();
          try {
            const chunks = knowledgeChunks(document);
            const indexed: Chunk[] = [];
            for (let offset = 0; offset < chunks.length; offset += 20) {
              const batch = chunks.slice(offset, offset + 20);
              const vectors = await this.models.embed(model, batch.map((chunk) => chunk.text));
              if (vectors.length !== batch.length) throw new Error("向量模型返回结果无效");
              indexed.push(...batch.map((chunk, index) => ({ ...chunk, vector: vectors[index]! })));
            }
            next.documents[document.id] = { version: document.version, chunks: indexed };
            if (runtime.revision === revision) {
              runtime.state = { model, documents: { ...runtime.state.documents, [document.id]: next.documents[document.id]! } };
              await this.persist(project, runtime.state);
            }
          } catch {
            failures[document.id] = document.version;
            runtime.failures[document.id] = document.version;
          } finally { delete runtime.activeDocument; this.changed(); }
        }
        if (runtime.revision !== revision) continue;
        await this.persist(project, next);
        if (runtime.revision !== revision) continue;
        runtime.state = next;
        runtime.failures = failures;
        runtime.status = Object.keys(failures).length ? "failed" : "ready";
        if (runtime.status === "failed") runtime.error = "部分文档索引未完成，请检查向量模型连接后重试。";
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
      runtime.status = "failed";
      runtime.error = "向量检索未完成，当前显示关键词结果。请检查模型连接后重试。";
      this.changed();
      return lexical.slice(0, limit);
    }
  }
}
