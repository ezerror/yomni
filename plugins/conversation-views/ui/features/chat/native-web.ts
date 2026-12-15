import type { ToolCall } from "@yomni/contracts";

function fields(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value ? value as Record<string, unknown> : {};
}
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";

/** Handles both flattened App Server actions and older saved calls. */
export function nativeWebAction(call: ToolCall) {
  if (call.name !== "cli.webSearch" || (call.executionOrigin && call.executionOrigin !== "codex-native")) return;
  const input = fields(call.input);
  const action = { ...input, ...fields(input.action) };
  const queries = [...new Set([
    ...(Array.isArray(action.queries) ? action.queries : []),
    action.query, input.query,
  ].map(text).filter(Boolean))];
  const url = text(action.url);
  const pattern = text(action.pattern);
  const kind = action.type === "findInPage" || pattern ? "find" :
    action.type === "openPage" || url ? "page" : "search";
  return { kind, url, pattern, queries, empty: !queries.length && !url && !pattern };
}

export function nativeWebData(output: unknown) {
  const value = fields(output);
  const list = Array.isArray(output) ? output : value.results ?? value.sources;
  const sources = Array.isArray(list) ? list.map(fields).filter(source =>
    text(source.url) || text(source.title) || text(source.snippet)) : [];
  return {
    sources,
    title: text(value.title),
    text: text(output) || text(value.text) || text(value.content) || text(value.snippet),
    url: text(value.url),
  };
}
