import { useEffect, useMemo, useState } from "react";
import { AlignJustify, FileCode2, FileText, Folder, Globe, LayoutGrid, ListTodo, MessageCircleQuestion, MousePointerClick, Play, Search, SquareTerminal, Wrench } from "lucide-react";
import { Button, Input, Select, ToolExecution, ToolExecutionData, type Locale, type ToolExecutionState } from "@modera/ui";
import data from "./tool-gallery-fixtures.json";
import "./tool-gallery.css";

type Node = { type: string; [key: string]: unknown };
type View = { title?: string; badge?: string; children?: Node[] };
type Fixture = { id: string; tool: string; input: unknown; output: unknown; view?: View; pendingView?: View; images?: { mimeType: string; data: string }[] };
type Definition = { id: string; title: string; locales?: { "zh-CN"?: { title?: string } }; presentation?: { icon?: string; kind?: string; tone?: "slate" | "blue" | "teal" | "violet" | "amber" | "rose"; targets?: string[]; metrics?: { path: string; format: string; label: string }[] } };
const fixtures = data.fixtures as Fixture[];
const definitions = data.definitions as Definition[];
const byId = new Map(definitions.map((definition) => [definition.id, definition]));
function ToolGlyph({ name }: { name?: string }) { const icons: Record<string, typeof Wrench> = { globe: Globe, browser: Globe, search: Search, file: FileText, folder: Folder, terminal: SquareTerminal, todo: ListTodo, question: MessageCircleQuestion, cursor: MousePointerClick }; const Icon = icons[name ?? ""] ?? Wrench; return <Icon size={14} />; }
const groupNames: Record<string, string> = { all: "全部工具", web: "网络搜索", browser: "浏览器", file: "文件读取", edit: "文件编辑", search: "项目搜索", terminal: "终端", tasks: "任务清单", question: "用户交互" };
function readPath(value: unknown, path: string): unknown { return path.split(".").reduce<unknown>((current, key) => current && typeof current === "object" ? (current as Record<string, unknown>)[key] : undefined, value); }
function targetOf(fixture: Fixture, definition: Definition): string {
  for (const key of ["url", "path", "title"]) { const value = readPath(fixture.output, key); if (typeof value === "string" && value) return key === "url" ? value.replace(/^https?:\/\//, "") : value; }
  for (const key of definition.presentation?.targets ?? ["path", "query", "command", "url", "action"]) { const value = readPath(fixture.input, key); if (typeof value === "string" && value) return value; }
  return "";
}
function metricOf(fixture: Fixture, definition: Definition): string {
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
function ToolView({ view }: { view: View }) { return <div className="tool-gallery-view">{view.title && <header><strong>{view.title}</strong>{view.badge && <small>{view.badge}</small>}</header>}{view.children?.map((node, index) => <ViewNode key={index} node={node} />)}</div>; }

export default function ToolGallerySample({ locale = "zh-CN" }: { locale?: Locale }) {
  const [filter, setFilter] = useState("");
  const [group, setGroup] = useState("all");
  const [state, setState] = useState<ToolExecutionState>("done");
  const [expanded, setExpanded] = useState(true);
  const [version, setVersion] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [seconds, setSeconds] = useState(5);
  useEffect(() => { if (!playing) return; const timer = window.setTimeout(() => { setState("done"); setPlaying(false); }, seconds * 1000); return () => window.clearTimeout(timer); }, [playing, seconds, version]);
  const groups = useMemo(() => ["all", ...new Set(definitions.map((definition) => definition.presentation?.kind ?? "other"))], []);
  const visible = fixtures.filter((fixture) => { const definition = byId.get(fixture.tool); return definition && (group === "all" || definition.presentation?.kind === group) && `${fixture.id} ${definition.title}`.toLowerCase().includes(filter.toLowerCase()); });
  return <div className="tool-gallery-sample">
    <div className="tool-gallery-intro"><span>INTERFACE LAB</span><h2>让每一步，都清晰可见。</h2><p>{definitions.length} 个工具 · {fixtures.length} 种结果场景。查看摘要、展开细节，或重放一次执行过程。</p></div>
    <div className="tool-gallery-categories" aria-label="工具分类">{groups.map((item) => <Button key={item} variant={group === item ? "secondary" : "quiet"} size="small" onClick={() => setGroup(item)}>{groupNames[item] ?? item}<small>{item === "all" ? fixtures.length : fixtures.filter((fixture) => byId.get(fixture.tool)?.presentation?.kind === item).length}</small></Button>)}</div>
    <div className="tool-gallery-toolbar"><Input label="搜索工具" hideLabel value={filter} onChange={setFilter} placeholder="搜索工具名称…" leftIcon={<Search size={15} />} /><div className="tool-gallery-mode"><Button size="icon" variant={expanded ? "secondary" : "quiet"} aria-label="展开卡片" onClick={() => { setExpanded(true); setVersion((v) => v + 1); }}><LayoutGrid size={16} /></Button><Button size="icon" variant={!expanded ? "secondary" : "quiet"} aria-label="折叠摘要" onClick={() => { setExpanded(false); setVersion((v) => v + 1); }}><AlignJustify size={16} /></Button></div><Select label="执行状态" value={state} onValueChange={(value) => { setPlaying(false); setState(value as ToolExecutionState); setVersion((v) => v + 1); }} options={[{ value: "done", label: "已完成" }, { value: "running", label: "持续等待" }, { value: "failed", label: "执行失败" }, { value: "interrupted", label: "已中断" }]} width="compact" /><Select label="模拟等待时长" value={String(seconds)} onValueChange={(value) => setSeconds(Number(value))} options={[5, 10, 20].map((value) => ({ value: String(value), label: `${value} 秒` }))} width="compact" /><Button variant="primary" size="small" onClick={() => { setState("running"); setPlaying(true); setVersion((v) => v + 1); }}><Play size={14} />{playing ? "重新播放" : "重放过程"}</Button></div>
    <p className="tool-gallery-hint" role="status">{playing ? `模拟执行中，${seconds} 秒后显示结果。` : state === "running" ? "持续等待模式：可以观察工具动效，手动切换状态结束。" : "点击摘要可单独展开。这里仅使用模拟数据，不执行工具。"}</p>
    <div className={expanded ? "tool-gallery-grid cards" : "tool-gallery-grid summaries"}>{visible.map((fixture) => { const definition = byId.get(fixture.tool)!; const view = state === "running" ? fixture.pendingView : state === "done" ? fixture.view : undefined; return <div className="tool-gallery-fixture" key={`${fixture.id}-${version}`}><div className="tool-gallery-fixture-label"><FileCode2 size={14} />{fixture.id}</div><ToolExecution name={fixture.tool} title={locale === "en" ? definition.title : definition.locales?.["zh-CN"]?.title ?? definition.title} target={targetOf(fixture, definition)} metric={metricOf(fixture, definition)} tone={definition.presentation?.tone} icon={<ToolGlyph name={definition.presentation?.icon} />} state={state} input={fixture.input} output={state === "failed" ? { error: "PREVIEW_TIMEOUT: 此处是模拟失败，实际操作未执行。" } : fixture.output} defaultOpen={expanded} locale={locale === "en" ? "en" : "zh"}>{view && <ToolView view={view} />}{fixture.images?.map((image, index) => <img className="tool-gallery-image" key={index} alt="工具截图" src={`data:${image.mimeType};base64,${image.data}`} />)}</ToolExecution></div>; })}</div>
  </div>;
}
