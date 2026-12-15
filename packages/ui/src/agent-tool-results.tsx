"use client";
export { ArtifactCard, WorkModePicker } from "./work-artifacts.js";
import { AgentDisclosure } from "./agent-disclosure.js";
import { webSource, SourceMark } from "./web-source.js";
import { PanelTop } from "./icons.js";
import { useId, useEffect, useLayoutEffect, useRef, useMemo, useState, type ReactNode } from "react";
import { ArrowUpRight, Check, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Circle, CircleDot, Code2, Cookie, Copy, ExternalLink, FileText, Folder, Globe2, LoaderCircle, Monitor, Search, Send, Terminal } from "./icons.js";
import { AgentTerminalControlResult } from "./agent-terminal-control.js";
export { AgentTerminalControlResult } from "./agent-terminal-control.js";
import { AgentExtensionResult } from "./agent-extension-result.js";
import { AgentBrowserOperationResult } from "./agent-browser-operation.js";
import { diffPageSize, lineDiff, unifiedLineDiff } from "./line-diff.js";
import {Tooltip} from "./tooltip.js";
import {IconButton} from "./primitives.js";
import { useLabel } from "./provider.js";
import { AgentFileResult, AgentSearchResult, AgentBrowserResult } from "./agent-structured-result.js";
export { AgentFileResult, AgentSearchResult, AgentBrowserResult } from "./agent-structured-result.js";
import { AgentDataResult } from "./agent-data-result.js";
import { AgentFileChange, type AgentFileChangeData } from "./agent-file-change.js";
import { AgentResultLink } from "./agent-result-link.js";
import { ToolExecutionData } from "./tool-execution.js";
import { PierreFileIcon as FileTypeIcon } from "./pierre-file-icon.js";
import { CapsuleButton } from "./capsule-toolbar.js";
import { AgentConsoleResult } from "./agent-console-result.js";
export { AgentWebPage, webPageHost } from "./agent-web-page.js";
export { AgentConsoleResult } from "./agent-console-result.js";

export type AgentToolNode = { type: string; [key: string]: unknown };
export type AgentToolViewData = { title?: string; badge?: string; children?: AgentToolNode[] };

const text = (node: AgentToolNode, key: string) => String(node[key] ?? "");

export function AgentWebResults({ items, query, queryLabel, countLabel, engine, maxResults }: { items: readonly Record<string, unknown>[]; query?: string; queryLabel?: string; countLabel?: string; engine?: string; maxResults?: number }) {
 const t=useLabel();
 const [selected,select]=useState(0);
 const [expanded,expand]=useState(false);
 const [reading,setReading]=useState(true);
 const readerId=useId();
 const sources=items.map(webSource);
 const index=Math.min(selected,items.length-1);
 const current=sources[index];
 const visible=expanded?sources:sources.slice(Math.floor(index/3)*3,Math.floor(index/3)*3+3);
 const link=(href:string,title:string)=>href&&<Tooltip content={t("打开原文","Open source")}><span className="yomni-source-open"><AgentResultLink href={href} data-open-external="true" aria-label={t("打开原文","Open source")+" · "+title}><ArrowUpRight size={14}/></AgentResultLink></span></Tooltip>;
 return <section className="yomni-agent-web-results">
 {query&&<div className="yomni-agent-result-meta"><span><Search size={12}/>{queryLabel&&<em>{queryLabel}</em>}<code>{query}</code></span><small>{items.length} {countLabel??t("条结果","results")}</small></div>}
 {(engine||maxResults!==undefined)&&<div className="yomni-web-search-parameters">{engine&&<span>{engine}</span>}{maxResults!==undefined&&<span>{t("结果上限","Result limit")} {maxResults}</span>}</div>}
 {!current?<div className="yomni-agent-empty"><Search size={14}/>{t("没有搜索结果","No search results")}</div>:<>
 <div className="yomni-source-grid">{visible.map((s,i)=>{
 const j=expanded?i:Math.floor(index/3)*3+i;
 return <div key={s.href+j} data-active={index===j}>
 <button type="button" aria-pressed={index===j} onClick={()=>{ select(j); setReading(true); }}><SourceMark source={s} size={18}/><span><b>{s.label}</b><small>{s.label===s.title ? s.snippet : s.title}</small></span></button>
 {link(s.href,s.title)}</div>})}</div>
 <button type="button" className="yomni-reader-toggle" aria-controls={readerId} aria-expanded={reading} onClick={()=>setReading(!reading)}>
   <PanelTop size={14}/>{t("来源预览","Source preview")}<span>{current.label}</span><ChevronDown size={12}/>
 </button>
 <AgentDisclosure id={readerId} open={reading}>
 <section className="yomni-source-reader"><header><Globe2 size={14}/><span>{current.host||current.label}</span>
 {items.length>3&&<button type="button" aria-expanded={expanded} onClick={()=>expand(!expanded)}>{expanded?t("收起","Less"):t("全部来源","All sources")}</button>}
 {items.length>1&&<><IconButton variant="quiet" size="small" aria-label={t("上一条来源","Previous source")} onClick={()=>select((index+items.length-1)%items.length)}><ChevronLeft size={14}/></IconButton>
 <small>{index+1} / {items.length}</small><IconButton variant="quiet" size="small" aria-label={t("下一条来源","Next source")} onClick={()=>select((index+1)%items.length)}><ChevronRight size={14}/></IconButton></>}
 {link(current.href,current.title)}</header>
 <div key={index} aria-live="polite"><strong>{current.title}</strong>{current.snippet&&<p>{current.snippet}</p>}</div></section></AgentDisclosure></>}
 </section>
}

export function AgentDocumentResult({ label, meta, value, preview }: { label: string; meta?: string; value: string; preview?: string }) {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState(false);
  const t = useLabel();
  const long = value.length > 360 || value.split("\n").length > 6;
  // Preserve line breaks when a plugin supplies a whitespace-collapsed excerpt.
  const excerpt = preview && preview !== value.replace(/\s+/g, " ").trim().slice(0, preview.length)
    ? preview : value.slice(0, 1200);
  const copy = async () => {
    try { await navigator.clipboard.writeText(value); setCopied(true); setError(false); window.setTimeout(() => setCopied(false), 1400); }
    catch { setError(true); }
  };
  return <section className={`yomni-agent-document${long ? " expandable" : ""}${expanded ? " expanded" : ""}`}><header><span><FileTypeIcon path={label} />{label}</span><span className="yomni-agent-document-actions">{meta && <small>{meta}</small>}<button type="button" aria-label={t("复制", "Copy")} onClick={() => void copy()}>{copied ? <Check size={14} /> : <Copy size={14} />}</button></span></header><div className="yomni-agent-document-body">{expanded ? value : excerpt}</div>{long && <footer><button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? t("收起", "Collapse") : t("展开", "Expand")}</button></footer>}{error && <small role="status">{t("复制失败，请手动选择文本复制。", "Copy failed. Select the text to copy manually.")}</small>}</section>;
}

export function AgentDiffResult({ before = "", after = "", patch, startLine = 1, truncated = false, paginate = false, reveal, review }: {
  review?: {open:boolean; toggle():void; label:ReactNode};
  before?: string;
  after?: string;
  patch?: string;
  startLine?: number;
  truncated?: boolean;
  paginate?: boolean;
  reveal?: { diffPage?: number } | undefined;
}) {
  const container = useRef<HTMLElement>(null);
  const scrollArea = useRef<HTMLDivElement>(null);
  const [showAfter,setShowAfter] = useState(false);
  const [narrow, setUnified] = useState(true);
  const unified = !!review || narrow;
  const source = useMemo(() => ({ before, after, patch, startLine }), [before, after, patch, startLine]);
  const [selection, setSelection] = useState<{ source: typeof source; page: number }>();
  const canPage = paginate && (patch !== undefined || !before || !after);
  const page = canPage && selection?.source === source ? selection.page : 0;
  useLayoutEffect(() => {
    if (!canPage || reveal?.diffPage === undefined) return;
    setShowAfter(false);
    setSelection({ source, page: reveal.diffPage });
  }, [canPage, reveal, source]);
  useLayoutEffect(() => {
    if (scrollArea.current) scrollArea.current.scrollTop = 0;
  }, [page]);
  useEffect(() => {
    const node = container.current;
    if (!node) return;
    const observer = new ResizeObserver(entries => setUnified((entries[0]?.contentRect.width ?? 0) < 720));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const diff = useMemo(
    () => source.patch === undefined
      ? lineDiff(source.before, source.after, source.startLine, page * diffPageSize)
      : unifiedLineDiff(source.patch, page * diffPageSize),
    [source, page],
  );
  const pages = Math.ceil(diff.rowCount / diffPageSize);
  const t = useLabel();
  const unifiedRows = useMemo(() => {
    const result: typeof diff.rows = [], removed: typeof diff.rows = [], added: typeof diff.rows = [];
    const flush = () => { result.push(...removed, ...added); removed.length = 0; added.length = 0; };
    for (const row of diff.rows) {
      if (row.left?.changed || row.right?.changed) {
        if (row.left) removed.push({ left: row.left });
        if (row.right) added.push({ right: row.right });
      } else {
        flush();
        result.push({ right: row.right ?? row.left });
      }
    }
    flush();
    return result;
  }, [diff]);
  const viewSwitch = patch===undefined&&<div className="yomni-diff-switch"><button type="button" aria-pressed={!showAfter} onClick={()=>setShowAfter(false)}>{t("差异","Diff")}</button><button type="button" aria-pressed={showAfter} onClick={()=>setShowAfter(true)}>{t("修改后","After")}</button></div>;
  const rows = unified ? unifiedRows : diff.rows;
  return (
    <section ref={container} className="yomni-agent-diff" data-diff-mode={unified ? "unified" : "split"} data-diff-page={page}>
      {review && <div className="yomni-review-heading">
        <button type="button" className="yomni-review-file" aria-expanded={review.open} onClick={review.toggle}>
          {review.label}
          <span className="yomni-review-counts"><span>+{diff.added}</span><span>−{diff.removed}</span></span>
          <ChevronDown size={14} />
        </button>
        {review.open && viewSwitch}
      </div>}
      {(!review || review.open) && <>
      <div className="yomni-agent-diff-stats">
        {!review && <><span>+{diff.added}</span><span>−{diff.removed}</span></>}
        {(truncated || (diff.truncated && !canPage)) && <small>{t("仅展示节选", "Excerpt")}</small>}
        {diff.newlineChanged && <small>{t("换行符已变更", "Newline changed")}</small>}
        {!review && viewSwitch}
        {!showAfter&&canPage && pages > 1 && (
          <div className="yomni-agent-diff-pages">
            <CapsuleButton title={t("上一页差异", "Previous diff page")} disabled={page === 0} onClick={() => setSelection({ source, page: page - 1 })}>
              <ChevronLeft size={14} />
            </CapsuleButton>
            <small role="status">{page + 1}/{pages}</small>
            <CapsuleButton title={t("下一页差异", "Next diff page")} disabled={page + 1 >= pages} onClick={() => setSelection({ source, page: page + 1 })}>
              <ChevronRight size={14} />
            </CapsuleButton>
          </div>
        )}
      </div>
      {showAfter&&patch===undefined?<pre className="yomni-diff-after">{after}</pre>:<div ref={scrollArea} className="yomni-agent-diff-lines" role="table" aria-label={t("文件差异", "File diff")}>
        {rows.map((row, index) => {
          const sides: readonly ("left" | "right")[] = unified
            ? [row.left ? "left" : "right"]
            : ["left", "right"];
          return (
            <div className="yomni-agent-diff-row" role="row" key={index}>
              {sides.map((side) => {
                const cell = row[side];
                const change = cell?.changed ? (side === "left" ? "removed" : "added") : "";
                const prefix = change === "removed" ? "− " : change === "added" ? "+ " : "  ";
                return (
                  <div key={side} role="cell" className={`yomni-agent-diff-cell ${change}`}>
                    <span>{cell?.line}</span>
                    <code data-diff-cell={cell ? `${side}:${cell.line}` : undefined}>
                      {cell ? `${prefix}${cell.text}` : ""}
                    </code>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>}
      </>}
    </section>
  );
}

export function AgentChoiceResult({ node, onAction }: { node: AgentToolNode; onAction?: (action: string, value?: string) => void }) {
  const options = Array.isArray(node.options) ? node.options : [];
  const initial = Array.isArray(node.selected) ? node.selected.filter((value): value is number => typeof value === "number") : [];
  const [selected, setSelected] = useState<number[]>(initial);
  const [response, setResponse] = useState(text(node, "responseText"));
  const readOnly = Boolean(node.readOnly);
  const multiple = Boolean(node.multiple);
  const toggle = (index: number) => !readOnly && setSelected((current) => multiple ? current.includes(index) ? current.filter((item) => item !== index) : [...current, index] : [index]);
  const submit = () => onAction?.(text(node, "action") || "submit", JSON.stringify({ selected, text: response.trim() }));
  return <form className="yomni-agent-choice" onSubmit={(event) => { event.preventDefault(); submit(); }}><fieldset disabled={readOnly}><div className="yomni-agent-choice-options">{options.map((option, index) => { const item = record(option) ? option : { label: String(option) }; const active = selected.includes(index); return <label key={index} data-selected={active}><input type={multiple ? "checkbox" : "radio"} checked={active} onChange={() => toggle(index)} /><span>{String(item.label ?? item.value ?? option)}</span>{item.description ? <small>{String(item.description)}</small> : null}</label>; })}</div>{(!readOnly || response) && <textarea rows={3} value={response} readOnly={readOnly} placeholder={text(node, "placeholder")} onChange={(event) => setResponse(event.target.value)} />}{!readOnly && <button type="submit" disabled={!selected.length && !response.trim()}><Send size={14} />{text(node, "label") || "提交回答"}</button>}</fieldset></form>;
}

export function AgentFormResult({ node, onAction }: { node: AgentToolNode; onAction?: (action: string, value?: string) => void }) {
  const [value, setValue] = useState(text(node, "initialValue"));
  return <form className="yomni-agent-form" onSubmit={(event) => { event.preventDefault(); if (!value.trim()) return; onAction?.(text(node, "action") || "submit", value); }}><input value={value} onChange={(event) => setValue(event.target.value)} placeholder={text(node, "placeholder")} /><button type="submit" disabled={!value.trim()} aria-label={text(node, "label") || "Send"}><Send size={14} /></button></form>;
}

export function AgentTaskResult({ items }: { items: readonly Record<string, unknown>[] }) {
  return <div className="yomni-agent-task-list">{items.map((item, index) => <div key={index} data-complete={item.status === "completed"}>{item.status === "completed" ? <CheckCircle2 size={16} /> : ["in_progress", "inProgress"].includes(String(item.status)) ? <CircleDot size={16} /> : <Circle size={16} />}<span>{String(item.content ?? item.title ?? "")}</span><small>{String(item.status ?? "")}</small></div>)}</div>;
}

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const fileChange = (value: unknown): value is AgentFileChangeData => record(value) && typeof value.before === "string" && typeof value.after === "string";
export function AgentToolOutput({ name, kind, value, input, locale = "zh", followOutput = false }: { name: string; kind?: string | undefined; value: unknown; input?: unknown; locale?: "zh" | "en"; followOutput?: boolean }) {
  const zh = locale !== "en";
  if (kind === "edit" && record(value)) {
    const files = Array.isArray(value.changes) ? value.changes : Array.isArray(value.files) ? value.files : undefined;
    if (files?.length && files.every(fileChange)) return <AgentFileChange value={{ ...value, files }} locale={locale} />;
    if (fileChange(value)) return <AgentFileChange value={value} locale={locale} />;
  }
  if (["skill_execute", "extensions_manage", "skill_resource_read"].includes(name)) return <AgentExtensionResult name={name} value={value} zh={zh} />;
  if (["terminal_open", "terminal_send", "terminal_read", "terminal_wait", "terminal_resize", "terminal_focus", "terminal_close", "terminal_list"].includes(name)) return <AgentTerminalControlResult name={name} value={value} input={input} zh={zh} />;
  if (kind === "file") return <AgentFileResult value={value} zh={zh} />;
  if (kind === "search") return <AgentSearchResult value={value} zh={zh} />;
  if (kind === "browser") return <AgentBrowserOperationResult name={name} input={input} value={value} zh={zh} />;
  if (kind === "terminal" && record(value)) return <AgentConsoleResult command={typeof value.command === "string" ? value.command : undefined} cwd={typeof value.cwd === "string" ? value.cwd : undefined} output={String(value.stdout ?? value.output ?? value.text ?? "")} status={typeof value.exitCode === "number" ? `${zh ? "退出码" : "Exit code"} ${value.exitCode}` : String(value.status ?? "")} description={typeof value.description === "string" ? value.description : undefined} followOutput={followOutput} />;
  if (kind === "tasks" && record(value) && Array.isArray(value.todos)) return <AgentTaskResult items={value.todos.filter(record)} />;
  if (kind === "web" && record(value) && Array.isArray(value.results)) return <AgentWebResults items={value.results.filter(record)} query={typeof value.query === "string" ? value.query : undefined} queryLabel={zh ? "查询" : "Query"} countLabel={zh ? "条结果" : "results"} />;
  return <AgentDataResult value={value} zh={zh} />;
}

export function AgentFileList({ items, path = "" }: { items: readonly Record<string, unknown>[]; path?: string }) {
  return <AgentFileResult value={{ entries: items, path }} />;
}
export function AgentSearchMatches({ items, empty }: { items: readonly Record<string, unknown>[]; empty: string }) {
  return items.length ? <AgentSearchResult value={{ matches: items }} /> : <div className="yomni-agent-empty"><Search size={16} />{empty}</div>;
}

export function AgentToolView({ view, onAction }: { view: AgentToolViewData; onAction?: (action: string, value?: string) => void }) {
  return <div className="yomni-agent-tool-view">{view.title && <header><strong>{view.title}</strong>{view.badge && <small>{view.badge}</small>}</header>}{view.children?.map((node, index) => <AgentToolViewNode key={index} node={node} onAction={onAction} />)}</div>;
}

export function AgentToolViewNode({ node, onAction }: { node: AgentToolNode; onAction?: (action: string, value?: string) => void }): ReactNode {
  if (node.type === "result-list" && Array.isArray(node.items)) return <AgentWebResults items={node.items as Record<string, unknown>[]} query={text(node, "query")} queryLabel={text(node, "queryLabel")} countLabel={text(node, "countLabel") || "results"} />;
  if (node.type === "document") return <AgentDocumentResult label={text(node, "label")} meta={text(node, "meta")} value={text(node, "text")} preview={text(node, "previewText")} />;
  if (node.type === "diff") return <AgentDiffResult before={text(node, "before")} after={text(node, "after")} />;
  if (node.type === "console") return <AgentConsoleResult command={text(node, "command")} output={text(node, "output")} status={text(node, "status")} cwd={text(node, "cwd")} />;
  if (node.type === "choice-form") return <AgentChoiceResult node={node} onAction={onAction} />;
  if (node.type === "form") return <AgentFormResult node={node} onAction={onAction} />;
  if (node.type === "progress") return <div className="yomni-agent-progress"><LoaderCircle size={15} /><span><strong>{text(node, "label")}</strong>{text(node, "description") && <small>{text(node, "description")}</small>}</span></div>;
  if (node.type === "status") { const state = text(node, "state"); return <div className="yomni-agent-status" data-state={state}>{state === "done" ? <CheckCircle2 size={16} /> : state === "running" ? <CircleDot size={16} /> : <Circle size={16} />}<span>{text(node, "label")}</span><small>{text(node, "detail")}</small></div>; }
  if (node.type === "link") return <article className="yomni-agent-link"><FileText size={13} /><AgentResultLink href={text(node, "url")}>{text(node, "label")}</AgentResultLink><ExternalLink size={11} /><small>{text(node, "description")}</small></article>;
  if (node.type === "code") return <pre className="yomni-agent-code"><code>{text(node, "code") || text(node, "text")}</code></pre>;
  if (node.type === "text") return <span className="yomni-agent-view-text" data-tone={text(node, "tone")}>{text(node, "text")}</span>;
  if (node.type === "button" || node.type === "open-slot") return <button type="button" className="yomni-agent-action" onClick={() => onAction?.(text(node, "action") || node.type, text(node, "target") || undefined)}>{text(node, "label") || text(node, "title")} {node.type === "open-slot" && "↗"}</button>;
  if ((node.type === "stack" || node.type === "row") && Array.isArray(node.children)) return <div className={`yomni-agent-${node.type}`}><AgentToolView view={{ children: node.children as AgentToolNode[] }} onAction={onAction} /></div>;
  return <ToolExecutionData value={node} />;
}
