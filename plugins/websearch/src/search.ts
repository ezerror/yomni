import manifest from "../yomni-manifest.json";
import { declaredTool } from "@yomni/plugin-sdk/agent";
import type { SearchResponse } from "./engines";
import type { EngineId } from "./search-engines";
import { rankSearchResults } from "./search-ranking";
export const searchDefinition = declaredTool(manifest, "web_search");

export async function searchConfiguredEngines(
  query: string,
  limit: number,
  engines: readonly EngineId[],
  blocked: readonly RegExp[],
  search: (engine: EngineId) => Promise<SearchResponse>,
  checkCancellation: () => void,
) {
  const settled = await Promise.allSettled(engines.map(search));
  checkCancellation();
  const responses = settled.flatMap((item) =>
    item.status === "fulfilled"
      ? [
          {
            ...item.value,
            results: item.value.results.filter(
              ({ url }) => !blocked.some((rule) => rule.test(url)),
            ),
          },
        ]
      : [],
  );
  if (!responses.length) {
    const failure = settled.find((item) => item.status === "rejected");
    throw failure?.reason ?? new Error("Search engines unavailable");
  }
  const outcomes = settled.map((item, index) => ({
    engine: engines[index]!,
    status:
      item.status === "fulfilled" ? item.value.status : ("error" as const),
  }));
  const results = rankSearchResults(query, responses, limit);
  let iconBudget = 2000;
  for (const result of results) {
    if ((result.icon?.length ?? 0) > iconBudget) delete result.icon;
    else iconBudget -= result.icon?.length ?? 0;
  }
  const status: SearchResponse["status"] = results.length
    ? "ok"
    : responses.some(
          (item) => item.status === "no_results" || item.status === "ok",
        )
      ? "no_results"
      : responses.some((item) => item.status === "challenge")
        ? "challenge"
        : "layout_changed";
  return {
    query,
    engine: engines[0]!,
    engines,
    outcomes,
    results,
    status,
    contentTrust: "untrusted" as const,
  };
}
