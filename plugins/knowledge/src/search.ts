import type { KnowledgeDocument } from "./store.ts";
import { blockSources } from "./blocks.ts";

export interface KnowledgeMatch {
  documentId: string;
  title: string;
  line: number;
  blockId?: string;
  sourceLocation?: string;
  library?: string;
  libraryName?: string;
  semanticScore?: number;
  excerpt: string;
  score: number;
  updatedAt: string;
}

function terms(text: string): string[] {
  const normalized = text.toLocaleLowerCase();
  const words = normalized.match(/[\p{L}\p{N}]+/gu) ?? [];
  const result: string[] = [];
  for (const word of words) {
    for (const piece of word.match(/\p{Script=Han}+|[^\p{Script=Han}]+/gu) ?? []) {
      if (/^[\p{Script=Han}]+$/u.test(piece)) {
        if (piece.length === 1) result.push(piece);
        else for (let i = 0; i < piece.length - 1; i++) result.push(piece.slice(i, i + 2));
      } else result.push(piece);
    }
  }
  return result;
}

function rawChunks(document: KnowledgeDocument) {
  if (document.blocks) return blockSources(document.blocks).filter((row) => row.text.trim()).flatMap((row) => {
    const parts: { line: number; text: string; blockId?: string }[] = [];
    for (let offset = 0; offset < row.text.length; offset += 1_400)
      parts.push({ ...row, text: row.text.slice(offset, offset + 1_400), line: row.line + row.text.slice(0, offset).split("\n").length - 1 });
    return parts;
  });
  const lines = document.content.split(/\r?\n/u);
  const result: { line: number; text: string; blockId?: string }[] = [];
  let start = 1;
  let body = "";
  const flush = () => {
    if (body.trim()) result.push({ line: start, text: body.trim() });
    body = "";
  };
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    if (/^#{1,6}\s/u.test(line) && body) flush();
    if (!body) start = index + 1;
    if (body.length + line.length > 1_400 && body) {
      flush();
      start = index + 1;
    }
    for (let offset = 0; offset < line.length; offset += 1_400) {
      if (offset > 0) { flush(); start = index + 1; }
      body += line.slice(offset, offset + 1_400);
    }
    body += "\n";
  }
  flush();
  return result;
}

export function knowledgeChunks(document: KnowledgeDocument) {
  return rawChunks(document).map((chunk) => {
    const source = document.sourceSections?.filter((section) => section.line <= chunk.line).at(-1);
    return { ...chunk, ...(source ? { sourceLocation: source.label } : {}) };
  });
}

/** Local lexical retrieval, including Han bigrams, with stable source locations. */
export function searchKnowledge(
  documents: readonly KnowledgeDocument[], query: string, limit = 8,
): KnowledgeMatch[] {
  const queryTerms = [...new Set(terms(query))];
  if (!queryTerms.length) return [];
  const candidates = documents.flatMap((document) =>
    knowledgeChunks(document).map((chunk) => ({ document, ...chunk, tokens: terms(`${document.title} ${chunk.text}`) })),
  );
  if (!candidates.length) return [];
  const frequency = new Map<string, number>();
  for (const candidate of candidates) {
    for (const term of new Set(candidate.tokens))
      frequency.set(term, (frequency.get(term) ?? 0) + 1);
  }
  const average = candidates.reduce((sum, row) => sum + row.tokens.length, 0) / candidates.length;
  const queryLower = query.toLocaleLowerCase().trim();
  return candidates
    .map(({ document, line, text, tokens, blockId, sourceLocation }) => {
      const counts = new Map<string, number>();
      for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
      let score = 0;
      for (const term of queryTerms) {
        const count = counts.get(term) ?? 0;
        if (!count) continue;
        const idf = Math.log(1 + (candidates.length - (frequency.get(term) ?? 0) + 0.5) / ((frequency.get(term) ?? 0) + 0.5));
        score += idf * (count * 2.2) / (count + 1.2 * (0.25 + 0.75 * tokens.length / Math.max(average, 1)));
      }
      if (document.title.toLocaleLowerCase().includes(queryLower)) score += 2;
      if (text.toLocaleLowerCase().includes(queryLower)) score += 1;
      return {
        documentId: document.id, title: document.title, line,
        excerpt: text.slice(0, 1_200), score: Math.round(score * 1000) / 1000,
        updatedAt: document.updatedAt,
        ...(blockId ? { blockId } : {}),
        ...(sourceLocation ? { sourceLocation } : {}),
      };
    })
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score || b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, Math.max(1, Math.min(limit, 12)));
}
