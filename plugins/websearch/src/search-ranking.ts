import type { SearchResponse, SearchResult } from "./engines";
import type { EngineId } from "./search-engines";

const stopWords = new Set([
  "the",
  "and",
  "for",
  "of",
  "to",
  "in",
  "with",
  "how",
  "what",
  "is",
  "a",
  "an",
]);
const tracking = /^(utm_.*|fbclid|msclkid|gclid|yclid)$/i;

function queryTerms(query: string) {
  const terms = new Set(
    (query.toLowerCase().match(/[a-z0-9][a-z0-9_+#.-]*/g) ?? []).filter(
      (term) => term.length > 1 && !stopWords.has(term),
    ),
  );
  for (const match of query.matchAll(
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu,
  )) {
    const chars = [...match[0]];
    if (chars.length === 1) terms.add(chars[0]!);
    for (let index = 1; index < chars.length; index++)
      terms.add(chars[index - 1]! + chars[index]!);
  }
  return [...terms];
}

function resultKey(raw: string) {
  const url = new URL(raw);
  url.hash = "";
  const keys = [...url.searchParams.keys()].filter((key) => tracking.test(key));
  for (const key of keys) url.searchParams.delete(key);
  url.searchParams.sort();
  return url.href;
}

function relevance(result: SearchResult, terms: readonly string[]) {
  if (!terms.length) return 0;
  const title = result.title.toLowerCase();
  const snippet = result.snippet.toLowerCase();
  const url = result.url.toLowerCase();
  return (
    terms.reduce(
      (score, term) =>
        score +
        (title.includes(term) ? 0.6 : 0) +
        (snippet.includes(term) ? 0.3 : 0) +
        (url.includes(term) ? 0.1 : 0),
      0,
    ) / terms.length
  );
}

export function rankSearchResults(
  query: string,
  responses: readonly SearchResponse[],
  limit: number,
) {
  const terms = queryTerms(query);
  const results = new Map<
    string,
    { result: SearchResult; relevance: number; ranks: Map<EngineId, number> }
  >();
  for (const response of responses) {
    for (const [rank, result] of response.results.entries()) {
      const key = resultKey(result.url);
      const score = relevance(result, terms);
      const existing = results.get(key);
      if (!existing)
        results.set(key, {
          result,
          relevance: score,
          ranks: new Map([[response.engine, rank]]),
        });
      else {
        if (!existing.ranks.has(response.engine))
          existing.ranks.set(response.engine, rank);
        if (score > existing.relevance) {
          existing.result = result;
          existing.relevance = score;
        }
      }
    }
  }
  const engineCount = Math.max(
    1,
    responses.filter(({ results }) => results.length > 0).length,
  );
  return [...results.values()]
    .map(({ result, relevance, ranks }) => ({
      result: { ...result, engines: [...ranks.keys()] },
      score:
        0.65 * relevance +
        (0.2 * ranks.size) / engineCount +
        0.15 / (1 + 0.2 * Math.min(...ranks.values())),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ result }) => result);
}
