import { FileText, Folder, Globe, ListTodo, MessageCircleQuestion, MousePointerClick, Search, SquareTerminal, Wrench } from "lucide-react";
import { Button, ToolExecutionData } from "@modera/ui";
import data from "./tool-gallery-fixtures.json";
import "./tool-gallery.css";

export type Node = { type: string; [key: string]: unknown };
export type View = { title?: string; badge?: string; children?: Node[] };
export type Fixture = { id: string; tool: string; input: unknown; output: unknown; view?: View; pendingView?: View; images?: { mimeType: string; data: string }[] };
export type Definition = { id: string; title: string; description?: string; locales?: { "zh-CN"?: { title?: string; description?: string } }; presentation?: { icon?: string; kind?: string; tone?: "slate" | "blue" | "teal" | "violet" | "amber" | "rose"; targets?: string[]; metrics?: { path: string; format: string; label: string }[] } };
export const fixtures = data.fixtures as Fixture[];
export const definitions = data.definitions as Definition[];
export const byId = new Map(definitions.map((definition) => [definition.id, definition]));
export function ToolGlyph({ name }: { name?: string }) { const icons: Record<string, typeof Wrench> = { globe: Globe, browser: Globe, search: Search, file: FileText, folder: Folder, terminal: SquareTerminal, todo: ListTodo, question: MessageCircleQuestion, cursor: MousePointerClick }; const Icon = icons[name ?? ""] ?? Wrench; return <Icon size={14} />; }
export const groupNames: Record<string, string> = { all: "全部工具", web: "网络搜索", browser: "浏览器", file: "文件读取", edit: "文件编辑", search: "项目搜索", terminal: "终端", tasks: "任务清单", question: "用户交互" };
function readPath(value: unknown, path: string): unknown { return path.split(".").reduce<unknown>((current, key) => current && typeof current === "object" ? (current as Record<string, unknown>)[key] : undefined, value); }
export function targetOf(fixture: Fixture, definition: Definition): string {
  for (const key of ["url", "path", "title"]) { const value = readPath(fixture.output, key); if (typeof value === "string" && value) return key === "url" ? value.replace(/^https?:\/\//, "") : value; }
  for (const key of definition.presentation?.targets ?? ["path", "query", "command", "url", "action"]) { const value = readPath(fixture.input, key); if (typeof value === "string" && value) return value; }
  return "";
}
export function metricOf(fixture: Fixture, definition: Definition): string {
  for (const spec of definition.presentation?.metrics ?? []) { const value = readPath(fixture.output, spec.path); const count = spec.format === "count" && Array.isArray(value) ? value.length : spec.format === "chars" && typeof value === "string" ? value.length : typeof value === "number" ? value : undefined; if (count !== undefined) return `${spec.format === "ms" ? (count / 1000).toFixed(1) : count.toLocaleString()} ${spec.format === "ms" ? "s" : spec.label}`; }
  return "";
}
function ViewNode({ node }: { node: Node }) {
  const s = (key: string) => String(node[key] ?? "");
  if (node.type === "text" || node.type === "status" || node.type === "progress") return <p className="tool-gallery-text" data-tone={s("tone")}>{s("text") || s("label") || s("message")}</p>;
  if (node.type === "link") return <a className="tool-gallery-link" href={s("url")} target="_blank" rel="noreferrer"><strong>{s("label")}</strong><small>{s("description")}</small></a>;
  if (node.type === "document") return <details className="tool-gallery-document"><summary>{s("label")} <small>{s("meta")}</small></summary><pre>{s("text") || s("previewText")}</pre></details>;
  if (node.type === "diff") return <div className="tool-gallery-diff"><pre data-side="before">{s("before") || "（新文件）"}</pre><pre data-side="after">{s("after")}</pre></div>;
  if (node.type === "console") return <div className="tool-gallery-console"><div>$ {s("command")}</div><pre>{s("output")}</pre><small>{s("status")}</small></div>;
  if (node.type === "code") return <pre className="tool-gallery-code">{s("code") || s("text")}</pre>;
  if (node.type === "result-list" && Array.isArray(node.items)) return <div className="tool-gallery-results">{node.items.map((item, index) => { const result = item as Record<string, unknown>; return <article key={index}><span>{index + 1}</span><div><a href={String(result.url ?? "")} target="_blank" rel="noreferrer">{String(result.title ?? result.url)}</a><p>{String(result.description ?? "")}</p></div></article>; })}</div>;
  if (node.type === "form" || node.type === "choice-form") return <div className="tool-gallery-form"><strong>{s("title") || s("label")}</strong><ToolExecutionData value={node} /></div>;
  if (node.type === "button") return <Button size="small" onClick={() => {}}>{s("label")}</Button>;
  if (node.type === "open-slot") return <div className="tool-gallery-slot">{s("label") || s("title")}</div>;
  return <ToolExecutionData value={node} />;
}
export function ToolView({ view }: { view: View }) { return <div className="tool-gallery-view">{view.title && <header><strong>{view.title}</strong>{view.badge && <small>{view.badge}</small>}</header>}{view.children?.map((node, index) => <ViewNode key={index} node={node} />)}</div>; }
