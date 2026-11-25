import { z } from "zod";
import { invalidResult, readResult, partialResult } from "./result-view";
import { engineNames, searchEngines } from "../src/search-engines";
const resultSchema = z.object({
  query: z.string().max(500),
  engine: z.enum(searchEngines),
  engines: z.array(z.enum(searchEngines)).max(searchEngines.length).optional(),
  outcomes: z
    .array(
      z.object({
        engine: z.enum(searchEngines),
        status: z.enum([
          "ok",
          "no_results",
          "challenge",
          "layout_changed",
          "error",
        ]),
      }),
    )
    .max(searchEngines.length)
    .optional(),
  status: z.enum(["ok", "no_results", "challenge", "layout_changed"]),
  results: z
    .array(
      z.object({
        title: z.string().max(300),
        url: z
          .string()
          .max(4000)
          .refine((value) => {
            try {
              const url = new URL(value);
              return (
                ["http:", "https:"].includes(url.protocol) &&
                !url.username &&
                !url.password
              );
            } catch {
              return false;
            }
          }),
        snippet: z.string().max(1200),
        source: z.string(),
        icon: z.string().max(20_000).optional(),
      }),
    )
    .max(10),
});
export function searchView(
  request: import("@yomni/plugin-sdk").PluginUiRequest,
): import("@yomni/plugin-sdk").PluginUiView {
  const zh = request.locale.startsWith("zh");
  const title = zh ? "网络搜索" : "Web search";
  const parsed = readResult(request.tool?.result, title, zh, {
    label: zh ? "正在搜索网页…" : "Searching the web…",
    description: zh
      ? "正在查找并整理与查询相关的结果"
      : "Finding and organizing relevant results",
  });
  if (parsed.view) return parsed.view;
  const validated = resultSchema.safeParse(parsed.value);
  if (!validated.success)
    return parsed.partial
      ? partialResult(title, parsed.value, zh)
      : invalidResult(title, zh);
  const result = validated.data;
  const unavailable = (result.outcomes ?? [])
    .filter(
      ({ status }) =>
        status === "challenge" ||
        status === "layout_changed" ||
        status === "error",
    )
    .map(({ engine }) => engineNames[engine])
    .join(", ");
  const input = request.tool?.input as { maxResults?: number } | undefined;
  const statuses = zh
    ? {
        no_results: "没有找到结果",
        challenge: "搜索引擎要求验证，已停止",
        layout_changed: "无法识别搜索页面结构，未返回结果",
        ok: "",
      }
    : {
        no_results: "No results",
        challenge: "Verification required; stopped",
        layout_changed: "Unrecognized search page layout",
        ok: "",
      };
  return {
    title: result.query,
    header: false,
    data: {
      kind: "search",
      ...result,
      engine: (result.engines ?? [result.engine])
        .map((id) => engineNames[id])
        .join(", "),
      partial: !!parsed.partial,
      limit: input?.maxResults ?? 5,
      message:
        result.status === "ok" && unavailable
          ? zh
            ? `${unavailable} 未返回结果`
            : `Results unavailable from ${unavailable}`
          : statuses[result.status],
    },
    children: [],
  };
}
