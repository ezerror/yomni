export const searchEngines = [
  "duckduckgo",
  "bing",
  "brave",
  "yahoo",
  "google",
  "startpage",
  "seznam",
  "yep",
] as const;

export type EngineId = (typeof searchEngines)[number];

export const engineNames: Record<EngineId, string> = {
  duckduckgo: "DuckDuckGo",
  bing: "Bing",
  brave: "Brave",
  yahoo: "Yahoo",
  google: "Google",
  startpage: "Startpage",
  seznam: "Seznam",
  yep: "Yep",
};

export function selectedEngines(values: Record<string, unknown>): EngineId[] {
  const selected = new Set(String(values.searchEngines ?? "").split(","));
  const engines = searchEngines.filter((id) => selected.has(id));
  if (engines.length) return engines;
  return [values.searchEngine === "bing" ? "bing" : "duckduckgo"];
}
