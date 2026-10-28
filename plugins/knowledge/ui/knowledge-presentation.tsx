import React from "react";
import { ToolExecution } from "@anypal/ui/tool-execution";
import type { PluginToolRendererProps } from "@anypal/contracts";
import KnowledgeSelection from "./knowledge-selection.tsx";

interface Props {
  context: { locale: string; tool: { name: string; input: unknown; result?: string } };
  presentation: { state: "running" | "done" | "failed" | "interrupted"; open: boolean; onOpenChange(open: boolean): void };
}
/** Both knowledge surfaces share the existing approved presentation entry. */
export default function KnowledgePresentation(props: Props | PluginToolRendererProps) {
  if ("call" in props) return <KnowledgeSelection {...props} />;
  return <KnowledgeResult {...props} />;
}

function KnowledgeResult({ context, presentation }: Props) {
  let output: unknown;
  try { output = context.tool.result ? JSON.parse(context.tool.result) : undefined; } catch { output = undefined; }
  const value = output && typeof output === "object" ? output as { status?: unknown; message?: unknown; matches?: unknown } : undefined;
  const matches = Array.isArray(value?.matches) ? value.matches.filter((item): item is { title: string; libraryName?: string; sourceLocation?: string; line: number; excerpt: string } =>
    !!item && typeof item.title === "string" && typeof item.excerpt === "string" && Number.isSafeInteger(item.line)) : [];
  const query = context.tool.input && typeof context.tool.input === "object" && "query" in context.tool.input ? String(context.tool.input.query) : "";
  const zh = context.locale.startsWith("zh");
  return <ToolExecution kind="search" name={context.tool.name} title={zh ? "搜索知识库" : "Search knowledge"} target={query} {...(presentation.state === "done" ? { metric: zh ? `${matches.length} 条来源` : `${matches.length} sources` } : {})} tone="blue" state={presentation.state} input={context.tool.input} output={output} open={presentation.open} onOpenChange={presentation.onOpenChange} locale={zh ? "zh" : "en"}>
    {matches.length ? <ol style={{ margin: 0, paddingLeft: "1.4em", display: "grid", gap: 12 }}>{matches.map((match, index) => <li key={index}>
      <strong>{match.libraryName ? `${match.libraryName} · ` : ""}{match.title}</strong><span> · {match.sourceLocation || (zh ? `第 ${match.line} 行` : `Line ${match.line}`)}</span>
      <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", marginTop: 4 }}>{match.excerpt}</div>
    </li>)}</ol> : <p>{typeof value?.message === "string" ? value.message : presentation.state === "running" ? (zh ? "正在检索…" : "Searching…") : (zh ? "没有找到来源。" : "No sources found.")}</p>}
  </ToolExecution>;
}
