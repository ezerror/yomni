import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ReactFlow, ReactFlowProvider, Background, Controls, MiniMap, Handle, Position, applyNodeChanges, useReactFlow, useStore, type Node, type NodeProps } from "@xyflow/react";
import { frontend } from "@modera/plugin-sdk/react";
import { Archive, ChevronDown, ChevronRight, GitBranch, LoaderCircle, MessageSquare, Maximize2, Check, Plus, Pencil, Trash2, X, LayoutGrid, Search, ArchiveRestore, FileText, Undo2, Redo2, Sparkles, Cpu, UserRound, Circle, AlertTriangle, Pause, Wrench } from "lucide-react";
import { Button, Dialog, Menu, UiProvider } from "@modera/ui";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { PluginSurfaceSnapshot, AttachmentExtraction } from "@modera/plugin-sdk";
import { nativeTurnTitle, type NativeTranscript, type NativeTurn, type NativeAttachment } from "../src/native-turns";
import { projectMap, turnKey } from "../src/project-map";
import type { NativeReference, NativeMaterial, NativeMaterialSource, NativeDraftNode } from "../src/types";
import { materialSummaryPrompt, nextMaterialSummary } from "../src/native-material-summary";
import { searchNativeTurns } from "../src/native-search";
import { extractiveSummary, type NodeSummary } from "../src/native-node-summary";
import { nativeMaterialDraftEdges } from "../src/native-material-draft-edges";
import { nativeExecutionLocks, nativeReferenceSignature, validateNativeReferenceEdit } from "../src/native-references";
import { nativeSelectionSources } from "../src/native-selection";
import { propagateNativeMaterialDifferences, type NativeMaterialDifference } from "../src/native-material-staleness";
import type { NativeContextDifference } from "../src/native-context-differences";
import { freeNativePosition, nativeLayoutSize, type NativeLayoutBox } from "../src/native-layout";

type TurnNode = Node<{ turn: NativeTurn; differences?: (NativeMaterialDifference | NativeContextDifference)[]; summary?: NodeSummary; zh: boolean; branch: boolean; collapsed: boolean; focus(): void; toggle(): void }, "turn">;
type MaterialNode = Node<{ zh: boolean; summary?: NativeMaterial["summary"]; skipSummary?: () => void; canvasId?: string; attachmentId: string; attachment?: NativeAttachment; sessionId?: string; messageId?: string; remove?: () => void }, "material">;
type DraftNode = Node<{ draft: NativeDraftNode; canvasId: string; zh: boolean; editing: boolean; moving: boolean; edit(): void; cancel(): void }, "draft">;
type DisplayNode = TurnNode | MaterialNode | DraftNode;
const materialFormats: Record<string, string> = { "text/plain": "TXT", "text/markdown": "Markdown", "text/csv": "CSV", "application/json": "JSON", "application/pdf": "PDF", "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "DOCX", "image/png": "PNG", "image/jpeg": "JPEG", "image/webp": "WebP", "image/gif": "GIF" };
function MaterialCard({ data, selected }: NodeProps<MaterialNode>) {
  const [attachment, setAttachment] = useState<NativeAttachment | undefined>(data.attachment);
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<AttachmentExtraction | null>(null);
  const [failure, setFailure] = useState("");
  const [loading, setLoading] = useState(false);
  const [starting, setStarting] = useState(false);
  const startingRef = useRef(false);
  const automaticPending = data.summary?.state === "queued" || data.summary?.state === "claimed" || data.summary?.state === "attention";
  const [passage, setPassage] = useState("");
  const request = useRef(0);
  useEffect(() => () => { request.current++; }, []);
  useEffect(() => {
    if (data.attachment) { setAttachment(data.attachment); return; }
    let alive = true;
    void frontend().materials.resolve([data.attachmentId]).then(values => { if (alive) setAttachment(values[0]); }).catch(cause => { if (alive) setFailure(String(cause)); });
    return () => { alive = false; };
  }, [data.attachmentId, data.attachment]);
  const read = async () => {
    if (!attachment) return;
    const id = ++request.current;
    setOpen(true); setLoading(true); setFailure(""); setResult(null); setPassage("");
    try {
      const value = data.sessionId && data.messageId ? await frontend().extractConversationAttachment(data.sessionId, data.messageId, data.attachmentId) : await frontend().materials.extract(data.attachmentId);
      if (id === request.current) setResult(value);
    } catch (cause) { if (id === request.current) setFailure(String(cause)); }
    finally { if (id === request.current) setLoading(false); }
  };
  const askMaterial = async (mode: "summary" | "ask" | "explain") => {
    if (!data.canvasId || !attachment || !result || startingRef.current || automaticPending || (mode !== "summary" && !passage)) return;
    startingRef.current = true; setStarting(true); setFailure("");
    let source: NativeMaterialSource | undefined;
    try {
      const content = mode === "summary"
        ? materialSummaryPrompt(attachment.name, data.zh)
        : `${data.zh ? mode === "explain" ? "请解释以下材料选区，结合原文说明含义、背景和局限。" : "请围绕以下材料选区展开探究，分析关键问题、依据和可验证的方法。" : mode === "explain" ? "Explain the selected passage in its source context, including meaning, background and limitations." : "Explore the selected passage: identify key questions, evidence and ways to verify its claims."}\n\n> ${passage.replace(/\n/g, "\n> ")}`;
      const receipt = await frontend().requestConversation({ workspaceKey: data.canvasId, content, sourceMaterial: { id: data.attachmentId, revision: result.revision }, references: [{ providerId: "modera.canvas.materials", resourceId: JSON.stringify({ canvasId: data.canvasId, attachmentId: data.attachmentId }), title: attachment.name.slice(0, 200) }] });
      source = { attachmentId: data.attachmentId, sessionId: receipt.sessionId, messageId: receipt.messageId, revision: result.revision };
      await frontend().action("materials.link", JSON.stringify({ canvasId: data.canvasId, attachmentId: data.attachmentId, sessionId: receipt.sessionId, messageId: receipt.messageId, revision: result.revision })).catch(cause => { throw new Error(`${data.zh ? "会话已启动，但来源连线保存失败。请勿重复发送。" : "Conversation started, but source link could not be saved. Do not resend."} ${String(cause)}`); });
      setOpen(false); request.current++;
    } catch (cause) {
      if (source) await frontend().action("materials.attention", JSON.stringify({ canvasId: data.canvasId, attachmentId: data.attachmentId, source, error: String(cause).slice(0, 2000) })).catch(() => {});
      setFailure(String(cause));
    }
    finally { startingRef.current = false; setStarting(false); }
  };
  const selectPassage = (element: HTMLElement) => {
    const selection = window.getSelection(), text = selection?.toString().trim() ?? "";
    setPassage(selection?.anchorNode && selection.focusNode && element.contains(selection.anchorNode) && element.contains(selection.focusNode) && text.length <= 4000 ? text : "");
  };
  const recoverSource = async () => {
    if (!data.canvasId || data.summary?.state !== "attention" || !data.summary.source || startingRef.current) return;
    startingRef.current = true; setStarting(true); setFailure("");
    try { await frontend().action("materials.link", JSON.stringify({ canvasId: data.canvasId, ...data.summary.source })); }
    catch (cause) { setFailure(String(cause)); }
    finally { startingRef.current = false; setStarting(false); }
  };
  return <><article className={`cv-material${selected ? " selected" : ""}`} onDoubleClick={event => { event.stopPropagation(); void read(); }}>
    {!data.sessionId && <Handle type="source" position={Position.Bottom} />}
    <header><FileText size={15} /><span>{data.zh ? "材料" : "Material"}</span><button type="button" disabled={!attachment} className="cv-icon nodrag" title={data.zh ? "阅读材料" : "Read material"} aria-label={data.zh ? "阅读材料" : "Read material"} onClick={event => { event.stopPropagation(); void read(); }}><Maximize2 size={14} /></button>{data.skipSummary && (data.summary?.state === "queued" || data.summary?.state === "attention" && !data.summary.source) && <button type="button" className="cv-icon nodrag" aria-label={data.zh ? "取消此材料自动摘要" : "Skip automatic summary"} title={data.zh ? "取消此材料自动摘要" : "Skip automatic summary"} onClick={event => { event.stopPropagation(); data.skipSummary!(); }}><X size={14} /></button>}{data.remove && <button type="button" className="cv-icon nodrag" title={data.zh ? "移出画布" : "Remove from canvas"} aria-label={data.zh ? "移出画布" : "Remove from canvas"} onClick={event => { event.stopPropagation(); data.remove!(); }}><Trash2 size={14} /></button>}</header>
    <h3 title={attachment?.name}>{attachment?.name ?? (data.zh ? "正在读取材料…" : "Loading material…")}</h3>
    {attachment?.previewText && <p>{attachment.previewText}</p>}
    {data.summary?.state === "attention" && <p role="alert" title={data.summary.error}>{data.summary.source ? (data.zh ? "会话已启动，来源连线待恢复" : "Conversation started; restore source link") : (data.zh ? "摘要暂停，需核对执行记录" : "Summary paused; review execution")}</p>}
    {data.summary?.state === "queued" && <p role="status">{data.zh ? "等待自动摘要" : "Summary queued"}</p>}
    {data.summary?.state === "claimed" && <p role="status">{data.zh ? "摘要启动已登记" : "Summary startup registered"}</p>}
    {!open && failure && <p role="alert">{failure}</p>}
    <footer><span title={attachment?.mimeType}>{attachment ? materialFormats[attachment.mimeType] ?? (data.zh ? "文件" : "File") : ""}</span><span>{attachment ? attachment.size < 1024 ? `${attachment.size} B` : attachment.size < 1048576 ? `${(attachment.size / 1024).toFixed(1)} KB` : `${(attachment.size / 1048576).toFixed(1)} MB` : ""}</span></footer>
  </article><Dialog open={open} onOpenChange={value => { setOpen(value); if (!value) request.current++; }} title={attachment?.name ?? (data.zh ? "材料" : "Material")} icon={<FileText size={18} />}>
    {data.summary?.state === "attention" && <p role="alert" style={{ overflowWrap: "anywhere" }}>{data.summary.error}</p>}
    {data.summary?.state === "attention" && data.summary.source && <Button size="small" loading={starting} onClick={() => void recoverSource()} aria-label={data.zh ? "恢复来源连线" : "Restore source link"}><GitBranch size={14} />{data.zh ? "恢复来源连线" : "Restore source link"}</Button>}
    {loading && <p role="status">{data.zh ? "正在解析材料…" : "Extracting material…"}</p>}
    {failure && <div role="alert"><p>{failure}</p><button type="button" onClick={() => void read()}>{data.zh ? "重试" : "Retry"}</button></div>}
    {result && <div className="cv-material-reader" data-source-revision={result.revision}>
      <p>{result.format.toUpperCase()}{result.pages ? ` · ${result.pages} ${data.zh ? "页" : "pages"}` : ""}</p>
      {result.truncated && <p role="status">{data.zh ? "正文超过解析上限，仅展示已提取部分。" : "Only the extracted portion is available; the text exceeds the extraction limit."}</p>}
      {result.warnings.map((warning, index) => <p role="status" key={index}>{warning}</p>)}
      <pre onMouseUp={event => selectPassage(event.currentTarget)} onKeyUp={event => selectPassage(event.currentTarget)} tabIndex={0} style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: "60vh", overflow: "auto", fontFamily: "inherit", fontSize: 14, lineHeight: 1.6 }}>{result.text}</pre>
      {!data.sessionId && data.canvasId && <div className="cv-material-actions">
        <Button size="small" loading={starting} disabled={automaticPending || result.truncated || !result.text.trim()} onClick={() => void askMaterial("summary")} aria-label={data.zh ? "总结材料" : "Summarize material"}>{!starting && <Sparkles size={14} />}{data.zh ? "总结材料" : "Summarize material"}</Button>
        {passage && <><Button size="small" disabled={automaticPending || starting || result.truncated} onClick={() => void askMaterial("explain")} aria-label={data.zh ? "解释选区" : "Explain selection"}><Sparkles size={14} />{data.zh ? "解释选区" : "Explain selection"}</Button><Button size="small" disabled={automaticPending || starting || result.truncated} onClick={() => void askMaterial("ask")} aria-label={data.zh ? "提问选区" : "Ask about selection"}><MessageSquare size={14} />{data.zh ? "提问选区" : "Ask about selection"}</Button></>}
      </div>}
    </div>}
  </Dialog></>;
}
function TurnCard({ data, selected }: NodeProps<TurnNode>) {
  const flow = useReactFlow();
  const [reading, setReading] = useState(false);
  const topicOnly = useStore(state => state.transform[2] < 0.4);
  const compact = useStore(state => state.transform[2] < 0.65);
  const folded = (data.collapsed || compact) && !data.turn.running;
  const summary = !data.turn.running && data.turn.answer.length >= 400 ? data.summary ?? extractiveSummary(data.turn.question, data.turn.answer) : undefined;
  const showSummary = summary && !reading;
  const outcomes = { completed: data.zh ? "已完成" : "Completed", cancelled: data.zh ? "已停止" : "Stopped", failed: data.zh ? "执行失败" : "Failed", interrupted: data.zh ? "执行中断" : "Interrupted", paused: data.zh ? "已暂停" : "Paused" };
  const status = data.turn.running ? (data.zh ? "执行中" : "Running") : data.turn.outcome ? outcomes[data.turn.outcome] : data.turn.answer ? (data.zh ? "已回答" : "Answered") : (data.zh ? "暂无回答" : "No response");
  const failed = data.turn.outcome === "failed" || data.turn.outcome === "interrupted";
  const StatusIcon = data.turn.running ? LoaderCircle : failed ? AlertTriangle : data.turn.outcome === "paused" ? Pause : data.turn.outcome === "cancelled" ? X : data.turn.answer || data.turn.outcome === "completed" ? Check : Circle;
  const toggle = () => {
    if (compact && folded) {
      const node = flow.getNode(turnKey(data.turn));
      if (node) void flow.setCenter(node.position.x + 190, node.position.y + 120, { zoom: 1, duration: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 180 });
      if (data.collapsed) data.toggle();
    } else data.toggle();
  };
  return <article className={`cv-turn${selected ? " selected" : ""}${folded ? " folded" : ""}${data.turn.running ? " running" : ""}${failed ? " failed" : ""}`} aria-label={nativeTurnTitle(data.turn)}>
    <Handle type="target" position={Position.Top} />
    <header className="cv-turn-meta">
      <button type="button" className="cv-icon nodrag" title={data.zh ? (folded ? "展开节点" : "折叠节点") : (folded ? "Expand node" : "Collapse node")} aria-label={data.zh ? "切换节点折叠" : "Toggle node collapse"} aria-expanded={!folded} onClick={event => { event.stopPropagation(); toggle(); }}>{folded ? <ChevronRight size={15} /> : <ChevronDown size={15} />}</button>
      <span className={`cv-turn-status${data.turn.running ? " active" : ""}${failed ? " error" : ""}`} title={status}><StatusIcon size={12} className={data.turn.running ? "cv-spin" : undefined} /><span>{status}</span></span>
      <div className="cv-turn-execution">
        {!!data.turn.models?.length && <span className="cv-turn-model" title={data.turn.models.join(", ")} aria-label={`${data.zh ? "执行模型" : "Execution model"}: ${data.turn.models.join(", ")}`}><Cpu size={12} /><span>{data.turn.models.join(", ")}</span></span>}
        {data.turn.actor && <span className="cv-turn-actor" title={data.turn.actor.name} aria-label={`${data.zh ? (data.turn.actor.kind === "delegate" ? "子智能体" : "执行角色") : (data.turn.actor.kind === "delegate" ? "Delegate" : "Execution role")}: ${data.turn.actor.name}`}><UserRound size={12} /><span>{data.turn.actor.name}</span></span>}
      </div>
      <button type="button" className="cv-icon nodrag" title={data.zh ? "查看完整会话" : "Open conversation details"} aria-label={data.zh ? "查看完整会话" : "Open conversation details"} onClick={event => { event.stopPropagation(); data.focus(); }}><Maximize2 size={14} /></button>
      <Menu className="cv-turn-menu nodrag nopan" label={data.zh ? "节点操作" : "Node actions"} items={[
        { label: data.zh ? "查看完整会话" : "Open conversation details", icon: Maximize2, onSelect: data.focus },
        { label: data.zh ? (folded ? "展开节点" : "折叠节点") : (folded ? "Expand node" : "Collapse node"), icon: folded ? ChevronDown : ChevronRight, onSelect: toggle },
      ]}>{null}</Menu>
    </header>
    <h3 title={nativeTurnTitle(data.turn)}>{nativeTurnTitle(data.turn)}</h3>
    {!!data.differences?.length && <details className="cv-turn-thinking nodrag nopan" aria-label={data.zh ? "来源变化" : "Source changes"}>
      <summary><AlertTriangle size={12} />{data.zh ? "回答来源已变化" : "Answer sources changed"}</summary>
      {data.differences.map(difference => <p key={`${"attachmentId" in difference ? difference.attachmentId : `${difference.reason}:${difference.source}`}:${difference.target}`} style={{ overflowWrap: "anywhere" }}>
        {"attachmentId" in difference ? `${data.zh ? "材料" : "Material"}: ${difference.attachmentId}` : difference.reason === "topology" ? (data.zh ? "上下文连线变化" : "Context connections changed") : `${difference.state === "unavailable" ? (data.zh ? "上游正文无法核对" : "Upstream content unavailable") : (data.zh ? "上游正文变化" : "Upstream content changed")}: ${difference.source}`}<br />
        {data.zh ? "生成时修订" : "Generated revision"}: {difference.generatedRevision}<br />
        {data.zh ? "当前修订" : "Current revision"}: {difference.currentRevision ?? (difference.state === "removed" ? (data.zh ? "已移出画布" : "Removed from canvas") : (data.zh ? "无法核对" : "Unavailable"))}
      </p>)}
    </details>}
    {folded ? <p className="cv-turn-excerpt" data-display-layer="overview">{summary ? topicOnly ? summary.topic : summary.abstract : data.turn.answer || (data.zh ? "暂无回答" : "No response yet")}</p> : <div className="cv-turn-reading nodrag nopan nowheel">
      {summary && <div className="cv-turn-reading-tabs" role="group" aria-label={data.zh ? "节点内容" : "Node content"}><button type="button" aria-pressed={!reading} onClick={() => setReading(false)}>{data.zh ? summary.kind === "generated" ? "摘要" : "原文摘录" : summary.kind === "generated" ? "Summary" : "Extract"}</button><button type="button" aria-pressed={reading} onClick={() => setReading(true)}>{data.zh ? "正文" : "Answer"}</button></div>}
      {data.turn.thinking && <details className="cv-turn-thinking"><summary>{data.zh ? "思考过程" : "Reasoning"}</summary><p>{data.turn.thinking.slice(0, 1600)}</p></details>}
      {showSummary ? <div className="cv-turn-summary" data-display-layer="summary"><strong>{summary.takeaway}</strong><p>{summary.brief.startsWith(summary.takeaway) ? summary.brief.slice(summary.takeaway.length).trim() : summary.brief}</p></div> : data.turn.answer ? <div className="cv-turn-prose" data-display-layer="answer"><ReactMarkdown remarkPlugins={[remarkGfm]}>{data.turn.answer}</ReactMarkdown></div> : <p className="cv-turn-placeholder">{data.zh ? (data.turn.running ? "正在处理…" : "暂无回答") : (data.turn.running ? "Working…" : "No response yet")}</p>}
    </div>}
    <footer><span className="cv-turn-kind" title={`${data.zh ? "所属会话" : "Session"}: ${data.turn.sessionId}${data.turn.sessionOrigin ? `\n${data.zh ? "分支来源" : "Branched from"}: ${data.turn.sessionOrigin.sessionId} / ${data.turn.sessionOrigin.messageId}` : ""}`}>{data.branch ? <GitBranch size={12} /> : <MessageSquare size={12} />}{data.zh ? (data.branch ? "分支起点" : data.turn.sessionTurn && data.turn.sessionTurn > 1 ? "同会话接续" : "问答轮次") : (data.branch ? "Branch start" : data.turn.sessionTurn && data.turn.sessionTurn > 1 ? "Session continuation" : "Q&A turn")}</span><span>{data.turn.sessionTurn ? data.zh ? `第 ${data.turn.sessionTurn} 轮` : `Turn ${data.turn.sessionTurn}` : data.zh ? "历史未完整载入" : "Partial history"}</span>{!!data.turn.toolCount && <button type="button" className="cv-turn-tools nodrag nopan" title={data.zh ? "查看工具过程" : "View tool activity"} aria-label={data.zh ? "查看工具过程" : "View tool activity"} onClick={event => { event.stopPropagation(); data.focus(); }}><Wrench size={12} />{data.turn.toolCount}</button>}{data.turn.truncated && <span>{data.zh ? "部分内容" : "Partial content"}</span>}</footer>
    <Handle type="source" position={Position.Bottom} />
  </article>;
}
function DraftCard({ data, selected, dragging }: NodeProps<DraftNode>) {
  const slot = useRef<HTMLDivElement>(null);
  const transform = useStore(state => state.transform.join(":"));
  const scale = useStore(state => state.transform[2]);
  useEffect(() => {
    if (!data.editing) return;
    if (data.moving || dragging) { void frontend().layoutComposerDraft(null); return; }
    let alive = true, frame = 0, previous = "", lastReported = 0;
    let binding = false, bound = false;
    const bind = async () => {
      if (!alive || binding || bound) return;
      binding = true;
      try {
        await frontend().focusComposerDraft({ workspaceKey: data.canvasId, draftId: data.draft.id, revision: data.draft.revision });
        if (alive) bound = true;
      } catch { /* A concurrent native rebind can retire this request; retry only on host change. */ }
      finally { binding = false; }
    };
    const unsubscribe = frontend().onChanged(() => { void bind(); });
    void bind();
    const update = () => {
      if (!alive) return;
      const rect = slot.current?.getBoundingClientRect();
      if (rect) {
        const value = { draftId: data.draft.id, revision: data.draft.revision, x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale };
        const signature = JSON.stringify(value);
        // Host relayout may retire a slot even when the final graph coordinates are unchanged.
        if (signature !== previous || performance.now() - lastReported >= 250) {
          previous = signature; lastReported = performance.now(); void frontend().layoutComposerDraft(value);
        }
      }
      frame = requestAnimationFrame(update);
    };
    update();
    return () => { alive = false; unsubscribe(); cancelAnimationFrame(frame); void frontend().layoutComposerDraft(null); };
  }, [data.canvasId, data.draft.id, data.draft.revision, data.editing, data.moving, dragging, transform, scale]);
  return <article className={`cv-draft${selected || data.editing ? " selected" : ""}`}>
    <Handle type="target" position={Position.Top} />
    <header className="cv-turn-meta"><Pencil size={14} /><span>{data.zh ? "草稿" : "Draft"}</span><span className="cv-draft-sources">{data.draft.sources.filter(source => !source.excluded).length} {data.zh ? "个来源" : "sources"}</span><button type="button" className="cv-icon nodrag" aria-label={data.zh ? "编辑问题" : "Edit question"} title={data.zh ? "编辑问题" : "Edit question"} onClick={event => { event.stopPropagation(); data.edit(); }}><Pencil size={14} /></button><button type="button" className="cv-icon nodrag" aria-label={data.zh ? "取消草稿" : "Cancel draft"} title={data.zh ? "取消草稿" : "Cancel draft"} onClick={event => { event.stopPropagation(); data.cancel(); }}><X size={14} /></button></header>
    <div ref={slot} className="cv-draft-input nodrag nopan nowheel" onClick={data.edit} />
  </article>;
}
const nodeTypes = { turn: TurnCard, material: MaterialCard, draft: DraftCard };
export function NativeCanvas({ snapshot }: { snapshot: PluginSurfaceSnapshot }) {
  const canvasId = (snapshot.view.data as { canvasId?: string }).canvasId;
  return <ReactFlowProvider key={canvasId}><NativeMap snapshot={snapshot} /></ReactFlowProvider>;
}
function NativeMap({ snapshot }: { snapshot: PluginSurfaceSnapshot }) {
  useEffect(() => { void frontend().ready().catch(() => {}); }, []);
  const transcript = (snapshot as PluginSurfaceSnapshot & { conversation?: NativeTranscript }).conversation;
  const data = snapshot.view.data as { drafts?: NativeDraftNode[]; autoSummarize?: boolean; materialSources?: NativeMaterialSource[]; materials?: NativeMaterial[]; canvasId?: string; canvasTitle?: string; pendingContinuation?: { source: string }; references?: NativeReference[]; canvases?: { id: string; title: string; archived: boolean; updatedAt: number }[]; positions?: { id: string; x: number; y: number }[]; collapsedNodeIds?: string[]; transcripts?: NativeTranscript[]; warnings?: string[] };
  const [editingDraft, setEditingDraft] = useState<string>();
  const [viewportMoving, setViewportMoving] = useState(false);
  const [movingDraft, setMovingDraft] = useState<string | null>(null);
  const positions = data.positions ?? [];
  const history = snapshot.view.data as { undoDepth?: number; redoDepth?: number };
  const viewport = (snapshot.view.data as { viewport?: { x: number; y: number; zoom: number } }).viewport;
  const positionSignature = JSON.stringify(positions);
  const appliedPositions = useRef("");
  const graph = useMemo(() => projectMap(data.transcripts ?? [], !data.canvasId || data.transcripts?.some(item => item.sessionId === transcript?.sessionId) ? transcript : undefined), [data.canvasId, data.transcripts, transcript]);
  const materialDifferences = (snapshot.view.data as { materialDifferences?: NativeMaterialDifference[] }).materialDifferences ?? [];
  const contextDifferences = (snapshot.view.data as { contextDifferences?: NativeContextDifference[] }).contextDifferences ?? [];
  const staleMaterials = propagateNativeMaterialDifferences<NativeMaterialDifference | NativeContextDifference>(graph.turns.map(turnKey), graph.edges, data.references ?? [], [...materialDifferences, ...contextDifferences]);
  const [nodes, setNodes] = useState<DisplayNode[]>([]);
  const [collapsed, setCollapsed] = useState<string[]>(data.collapsedNodeIds ?? []);
  const [error, setError] = useState("");
  const [managing, setManaging] = useState(false);
  const managerRef = useRef<HTMLDivElement>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [libraryQuery, setLibraryQuery] = useState("");
  const [libraryArchived, setLibraryArchived] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const search = useMemo(() => searchNativeTurns(graph.turns, searchQuery), [graph.turns, searchQuery]);
  const [rename, setRename] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const uploading = useRef(false);
  const [selectedReference, setSelectedReference] = useState<string | null>(null);
  const [selectedDraftReference, setSelectedDraftReference] = useState<string | null>(null);
  const pendingReferences = useRef<string | undefined>(undefined);
  const [referenceSaving, setReferenceSaving] = useState(false);
  const references = data.references ?? [];
  const referenceKey = (edge: Pick<NativeReference, "source" | "target">) => JSON.stringify([edge.source, edge.target]);
  const selectedStructural = graph.edges.find(edge => referenceKey(edge) === selectedReference);
  const selectedOverride = references.find(edge => referenceKey(edge) === selectedReference);
  const selectedEdge = selectedOverride ?? (selectedStructural ? { source: selectedStructural.source, target: selectedStructural.target, depth: "full" as const, excluded: false } : undefined);
  const editableReferences = selectedEdge && !selectedOverride ? [...references, selectedEdge] : references;
  const selectedDraftEdge = (data.drafts ?? []).flatMap(draft => draft.sources.map(source => ({ draft, source }))).find(({ draft, source }) => `draft-reference:${draft.id}:${source.source}` === selectedDraftReference);
  const referenceBusy = busy || referenceSaving || graph.turns.some(turn => turn.running) || [...(data.transcripts ?? []), ...(transcript ? [transcript] : [])].some(item => item.run && ["starting", "running", "pause-requested", "paused"].includes(item.run.status));
  const referenceEditingBusy = busy || referenceSaving;
  const executionLocks = nativeExecutionLocks(graph.turns, [...(data.transcripts ?? []), ...(transcript ? [transcript] : [])]);
  const selectedNodes = nodes.filter(node => node.selected);
  let selectionSources: ReturnType<typeof nativeSelectionSources> | undefined;
  try { selectionSources = nativeSelectionSources(selectedNodes.map(node => node.id), graph.turns, new Set(executionLocks)); }
  catch { /* Invalid selections cannot create a native conversation draft. */ }
  const stageSelection = async () => {
    if (!data.canvasId || busy || !selectionSources) return;
    setBusy(true); setError("");
    try {
      await frontend().action("drafts.stage", JSON.stringify({ canvasId: data.canvasId, draftId: crypto.randomUUID(), sources: selectionSources }));
      setNodes(current => current.map(node => ({ ...node, selected: false })));
    } catch (cause) { setError(String(cause)); }
    finally { setBusy(false); }
  };
  let selectedReferenceBusy = referenceEditingBusy;
  if (selectedEdge) {
    try { validateNativeReferenceEdit(graph.turns.map(turnKey), graph.edges, references, editableReferences.map(edge => edge === selectedEdge ? { ...edge, excluded: !edge.excluded } : edge), executionLocks); }
    catch { selectedReferenceBusy = true; }
  }
  useEffect(() => {
    if (pendingReferences.current === nativeReferenceSignature(references)) { pendingReferences.current = undefined; setReferenceSaving(false); }
  }, [data.references]);
  const saveReferences = async (next: NativeReference[]) => {
    if (!data.canvasId || referenceEditingBusy) return;
    try { validateNativeReferenceEdit(graph.turns.map(turnKey), graph.edges, references, next, executionLocks); }
    catch (error) { setError(String(error)); return; }
    pendingReferences.current = nativeReferenceSignature(next); setReferenceSaving(true);
    setBusy(true); setError("");
    try { await frontend().action("references.set", JSON.stringify({ canvasId: data.canvasId, references: next })); }
    catch (cause) { pendingReferences.current = undefined; setReferenceSaving(false); setError(String(cause)); }
    finally { setBusy(false); }
  };
  const flow = useReactFlow();
  const editDraft = (draft: NativeDraftNode) => {
    setEditingDraft(draft.id);
    void flow.setCenter(draft.x + 230, draft.y + 160, { zoom: 1 });
  };
  const knownDrafts = useRef({ canvasId: data.canvasId, ids: new Set((data.drafts ?? []).map(draft => draft.id)) });
  const draftIdentitySignature = JSON.stringify((data.drafts ?? []).map(draft => draft.id));
  useEffect(() => {
    const previous = knownDrafts.current;
    knownDrafts.current = { canvasId: data.canvasId, ids: new Set((data.drafts ?? []).map(draft => draft.id)) };
    if (previous.canvasId !== data.canvasId) { setEditingDraft(undefined); return; }
    const added = [...(data.drafts ?? [])].reverse().find(draft => !previous.ids.has(draft.id));
    if (added) editDraft(added);
  }, [data.canvasId, draftIdentitySignature]);
  const patchDraft = async (draft: NativeDraftNode, patch: object) => {
    if (!data.canvasId || busy) return;
    setBusy(true);
    try { await frontend().action("drafts.patch", JSON.stringify({ canvasId: data.canvasId, draftId: draft.id, revision: draft.revision, ...patch })); }
    catch (cause) { setError(String(cause)); }
    finally { setBusy(false); }
  };
  const addDraftSource = (target: string, source: string) => {
    const draft = data.drafts?.find(item => `draft:${item.id}` === target);
    if (!draft) return false;
    if (draft.sources.some(item => item.source === source)) return true;
    if (graph.turns.some(turn => turnKey(turn) === source && turn.running)) { setError("Wait for the source node to finish"); return true; }
    if (!graph.turns.some(turn => turnKey(turn) === source) && !(data.materials ?? []).some(item => `standalone:${item.attachmentId}` === source)) return true;
    void patchDraft(draft, { sources: [...draft.sources, { source, depth: "full", excluded: false }] });
    return true;
  };
  const zh = snapshot.locale.startsWith("zh");
  const summaryWorking = useRef(false), summaryAlive = useRef(true);
  const [summaryGeneration, summaryTick] = useState(0);
  useEffect(() => { summaryAlive.current = true; return () => { summaryAlive.current = false; }; }, []);
  useEffect(() => {
    const material = nextMaterialSummary(data.materials ?? [], graph.turns), canvasId = data.canvasId;
    if (!canvasId || data.autoSummarize === false || !material || referenceBusy || summaryWorking.current) return;
    summaryWorking.current = true;
    void (async () => {
      let claimed = false;
      let source: NativeMaterialSource | undefined;
      try {
        await frontend().action("materials.claim", JSON.stringify({ canvasId, attachmentId: material.attachmentId }));
        claimed = true;
        const result = await frontend().materials.extract(material.attachmentId);
        if (!summaryAlive.current) throw new Error("Canvas changed before summary startup; review before retrying");
        if (result.truncated || !result.text.trim()) throw new Error(zh ? "材料正文为空或超过解析上限，摘要未启动。" : "Material is empty or exceeds the extraction limit; summary not started.");
        const receipt = await frontend().requestConversation({ workspaceKey: canvasId, content: materialSummaryPrompt(result.attachment.name, zh), sourceMaterial: { id: material.attachmentId, revision: result.revision }, references: [{ providerId: "modera.canvas.materials", resourceId: JSON.stringify({ canvasId, attachmentId: material.attachmentId }), title: result.attachment.name.slice(0, 200) }] });
        source = { attachmentId: material.attachmentId, sessionId: receipt.sessionId, messageId: receipt.messageId, revision: result.revision };
        await frontend().action("materials.link", JSON.stringify({ canvasId, attachmentId: material.attachmentId, sessionId: receipt.sessionId, messageId: receipt.messageId, revision: result.revision }));
      } catch (cause) {
        if (claimed) await frontend().action("materials.attention", JSON.stringify({ canvasId, attachmentId: material.attachmentId, ...(source ? { source } : {}), error: `${zh ? "自动摘要暂停，请核对执行记录，勿重复发送。" : "Automatic summary paused. Review execution before resending."} ${String(cause)}`.slice(0, 2000) })).catch(() => {});
        if (summaryAlive.current) setError(String(cause));
      } finally { summaryWorking.current = false; if (claimed && summaryAlive.current) summaryTick(value => value + 1); }
    })();
  }, [data.canvasId, data.materials, data.autoSummarize, graph, referenceBusy, zh, summaryGeneration]);
  const catalog = (data.canvases ?? []).slice().sort((a, b) => b.updatedAt - a.updatedAt);
  const recentCanvases = catalog.filter(canvas => !canvas.archived).slice(0, 7);
  const libraryCanvases = catalog.filter(canvas => canvas.archived === libraryArchived && canvas.title.toLocaleLowerCase().includes(libraryQuery.trim().toLocaleLowerCase()));
  useEffect(() => {
    if (!managing) return;
    const dismiss = () => { setManaging(false); setRename(null); setDeleting(false); };
    const outside = (event: PointerEvent) => { if (!managerRef.current?.contains(event.target as Element)) dismiss(); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { event.stopPropagation(); dismiss(); } };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", escape); };
  }, [managing]);
  const manage = async (id: string, value: object) => {
    if (busy) return;
    setBusy(true); setError(""); setManaging(false);
    if (id === "canvas.select" || id === "canvas.create") setLibraryOpen(false);
    try { await frontend().action(id, JSON.stringify(value)); setRename(null); setDeleting(false); }
    catch (cause) { setError(String(cause)); }
    finally { setBusy(false); }
  };
  const saveRename = () => {
    if (!busy && rename?.trim()) void manage("canvas.rename", { canvasId: data.canvasId, title: rename });
  };
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "z") return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, [contenteditable]:not([contenteditable='false']), [role='dialog']") || document.querySelector("[role='dialog']") || !data.canvasId || referenceEditingBusy) return;
      const direction = event.shiftKey ? "redo" : "undo";
      if (!(direction === "undo" ? history.undoDepth : history.redoDepth)) return;
      event.preventDefault();
      void manage(`display.${direction}`, { canvasId: data.canvasId });
    };
    document.addEventListener("keydown", keydown);
    return () => document.removeEventListener("keydown", keydown);
  }, [data.canvasId, referenceEditingBusy, history.undoDepth, history.redoDepth]);
  const savedCollapse = JSON.stringify(data.collapsedNodeIds ?? []);
  useEffect(() => setCollapsed(JSON.parse(savedCollapse)), [savedCollapse]);
  const previousTurns = useRef<Set<string> | undefined>(undefined);
  const turnIds = graph.turns.map(turnKey).join("|");
  useEffect(() => {
    const ids = new Set(graph.turns.map(turnKey)), previous = previousTurns.current;
    previousTurns.current = ids;
    if (!previous) return;
    const parents = graph.edges.filter(edge => ids.has(edge.target) && !previous.has(edge.target)).map(edge => edge.source);
    const next = [...new Set([...collapsed, ...parents])];
    if (next.length === collapsed.length) return;
    setCollapsed(next);
    void saveDisplay("collapsed", next);
  }, [turnIds]);
  const focus = (turn: NativeTurn) => void frontend().focusConversationMessage(turn.id, turn.sessionId).catch(cause => setError(String(cause)));
  const locateSearchResult = (turn: NativeTurn) => {
    const id = turnKey(turn);
    if (!flow.getNode(id)) { setError(zh ? "节点已不在当前画布中。" : "Node is no longer in this canvas."); return; }
    setSearchOpen(false);
    setNodes(current => current.map(node => ({ ...node, selected: node.id === id })));
    void flow.fitView({ nodes: [{ id }], padding: 0.35, minZoom: 0.5, maxZoom: 1 }).then(() => {
      if (summaryAlive.current) return frontend().focusConversationMessage(turn.id, turn.sessionId);
    }).catch(cause => setError(String(cause)));
  };
  const saveDisplay = (id: string, value: unknown) => frontend().action(data.canvasId ? `${id}.scoped` : id, JSON.stringify(data.canvasId ? { canvasId: data.canvasId, value } : value)).catch(cause => setError(String(cause)));
  const toggle = (id: string) => {
    const next = collapsed.includes(id) ? collapsed.filter(value => value !== id) : [...collapsed, id];
    setCollapsed(next);
    void saveDisplay("collapsed", next);
  };
  useEffect(() => {
    const positionsChanged = appliedPositions.current !== positionSignature;
    appliedPositions.current = positionSignature;
    setNodes(current => {
      const visibleIds = new Set([...graph.turns.flatMap(turn => [turnKey(turn), ...(turn.attachments ?? []).map(file => `material:${turnKey(turn)}:${file.id}`)]), ...(data.materials ?? []).map(material => `standalone:${material.attachmentId}`), ...(data.drafts ?? []).map(draft => `draft:${draft.id}`)]);
      const fixed: NativeLayoutBox[] = current.filter(node => visibleIds.has(node.id) && (!positionsChanged || node.dragging || positions.some(item => item.id === node.id))).map(node => {
        const saved = positions.find(item => item.id === node.id);
        return { ...(node.dragging ? node.position : positionsChanged && saved ? saved : node.position), ...nativeLayoutSize(node.type!) };
      });
      for (const saved of positions.filter(item => visibleIds.has(item.id) && !current.some(node => node.id === item.id))) fixed.push({ ...saved, ...nativeLayoutSize(saved.id.startsWith("standalone:") || saved.id.startsWith("material:") ? "material" : "turn") });
      for (const turn of graph.turns) {
        const saved = positions.find(item => item.id === turnKey(turn)), existing = current.find(node => node.id === turnKey(turn));
        const origin = saved ?? (!positionsChanged ? existing?.position : undefined);
        if (!origin) continue;
        (turn.attachments ?? []).forEach((file, index) => {
          const id = `material:${turnKey(turn)}:${file.id}`;
          if (!positions.some(item => item.id === id) && (positionsChanged || !current.some(node => node.id === id))) fixed.push({ x: origin.x + 420, y: origin.y + index * 190, ...nativeLayoutSize("material") });
        });
      }
      for (const material of data.materials ?? []) fixed.push({ ...(positions.find(item => item.id === `standalone:${material.attachmentId}`) ?? material), ...nativeLayoutSize("material") });
      for (const draft of data.drafts ?? []) fixed.push({ x: draft.x, y: draft.y, ...nativeLayoutSize("draft") });
      return [...graph.turns.flatMap<DisplayNode>(turn => {
      const id = turnKey(turn), saved = positions.find(position => position.id === id), existing = current.find(node => node.id === id);
      const preferred = graph.positions.get(id)!;
      const size = nativeLayoutSize("turn", turn.attachments?.length);
      const position = existing?.dragging ? existing.position : saved ? { x: saved.x, y: saved.y } : !positionsChanged && existing ? existing.position : freeNativePosition(preferred, size, fixed);
      if (!saved && (positionsChanged || !existing)) fixed.push({ ...position, ...size });
      const summary = (snapshot.view.data as { nodeSummaries?: { id: string; summary: NodeSummary }[] }).nodeSummaries?.find(item => item.id === id)?.summary;
      const display = { turn, differences: staleMaterials.get(id), ...(summary ? { summary } : {}), zh, branch: graph.edges.some(edge => edge.target === id && edge.branch), collapsed: collapsed.includes(id), focus: () => focus(turn), toggle: () => toggle(id) };
      const materials: MaterialNode[] = (turn.attachments ?? []).map((attachment, index) => {
        const materialId = `material:${id}:${attachment.id}`, savedMaterial = positions.find(item => item.id === materialId), existingMaterial = current.find(item => item.id === materialId);
        const defaultPosition = { x: position.x + 420, y: position.y + index * 190 };
        return { id: materialId, type: "material", position: positionsChanged ? savedMaterial ?? defaultPosition : existingMaterial?.position ?? savedMaterial ?? defaultPosition, data: { zh, attachmentId: attachment.id, attachment, sessionId: turn.sessionId, messageId: turn.id }, ...(existingMaterial?.selected ? { selected: true } : {}) };
      });
      return [{ id, type: "turn", position, data: display, ...(existing?.selected ? { selected: true } : {}) }, ...materials];
    }), ...(data.materials ?? []).map<MaterialNode>(material => {
      const id = `standalone:${material.attachmentId}`, saved = positions.find(item => item.id === id), existing = current.find(node => node.id === id);
      const position = positionsChanged ? saved ?? { x: material.x, y: material.y } : existing?.position ?? saved ?? { x: material.x, y: material.y };
      return { id, type: "material", position, data: { zh, summary: material.summary, skipSummary: () => void manage("materials.skip", { canvasId: data.canvasId, attachmentId: material.attachmentId }), ...(data.canvasId ? { canvasId: data.canvasId } : {}), attachmentId: material.attachmentId, remove: () => void manage("materials.remove", { canvasId: data.canvasId, attachmentId: material.attachmentId }) }, ...(existing?.selected ? { selected: true } : {}) };
    }), ...(data.drafts ?? []).map<DraftNode>(draft => ({ id: `draft:${draft.id}`, type: "draft", position: current.find(item => item.id === `draft:${draft.id}` && item.dragging)?.position ?? { x: draft.x, y: draft.y }, data: { draft, canvasId: data.canvasId!, zh, editing: editingDraft === draft.id, moving: viewportMoving || movingDraft === draft.id, edit: () => editDraft(draft), cancel: () => { void frontend().action("drafts.cancel", JSON.stringify({ canvasId: data.canvasId, draftId: draft.id, revision: draft.revision })).catch(cause => setError(String(cause))); } }, ...(editingDraft === draft.id ? { selected: true } : {}) }))];
    });
  }, [graph, zh, collapsed, positionSignature, data.materials, snapshot.view.data, editingDraft, viewportMoving, movingDraft]);
  const nodeKey = nodes.map(node => node.id).join(":");
  const automaticLayoutWrite = useRef("");
  useEffect(() => {
    if (!data.canvasId || nodes.some(node => node.dragging)) return;
    if (graph.turns.some(turn => !nodes.some(node => node.type === "turn" && node.id === turnKey(turn) && node.data.turn === turn))) return;
    const missing = nodes.filter(node => node.type !== "draft" && !node.id.startsWith("standalone:") && !positions.some(item => item.id === node.id))
      .map(node => ({ id: node.id, x: node.position.x, y: node.position.y }));
    if (!missing.length) { automaticLayoutWrite.current = ""; return; }
    const value = JSON.stringify({ canvasId: data.canvasId, value: missing });
    if (automaticLayoutWrite.current === value) return;
    automaticLayoutWrite.current = value;
    void frontend().action("positions.ensure", value).catch(cause => setError(String(cause)));
  }, [nodes, graph, positionSignature, data.canvasId]);
  const initialFraming = useRef(!!viewport);
  useEffect(() => {
    if (!nodeKey || initialFraming.current) return;
    const timer = setTimeout(() => {
      if (initialFraming.current) return;
      initialFraming.current = true;
      void flow.fitView({ padding: 0.2, maxZoom: 1, duration: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 180 });
    }, 100);
    return () => clearTimeout(timer);
  }, [nodeKey, flow]);
  const overriddenEdges = new Set(references.map(referenceKey));
  const draftReceipts = (snapshot.view.data as { draftReceipts?: import("../src/types").NativeCanvas["draftReceipts"] }).draftReceipts;
  const edges = [...graph.edges.filter(edge => !overriddenEdges.has(referenceKey(edge))).map(edge => ({ ...edge, type: "smoothstep", style: { stroke: edge.branch ? "#b2832e" : "#5d7bb3", strokeWidth: 1.6 } })), ...references.map(edge => ({ id: `reference:${referenceKey(edge)}`, source: edge.source, target: edge.target, type: "smoothstep", label: zh ? (edge.excluded ? "已排除" : "引用") : (edge.excluded ? "Excluded" : "Reference"), style: { stroke: edge.excluded ? "#8a8d94" : "#288b73", strokeWidth: 2, strokeDasharray: "6 4", opacity: edge.excluded ? 0.5 : 1 } }))];
  const style = Object.fromEntries(Object.entries(snapshot.theme?.colors ?? {}).filter(([, value]) => value !== undefined).map(([key, value]) => [`--mu-${key}`, value])) as CSSProperties;
  for (const draft of data.drafts ?? []) for (const source of draft.sources) edges.push({ id: `draft-reference:${draft.id}:${source.source}`, source: source.source, target: `draft:${draft.id}`, type: "smoothstep", label: source.excluded ? (zh ? "已排除" : "Excluded") : (zh ? "上下文" : "Context"), style: { stroke: source.excluded ? "#8a8d94" : "#288b73", strokeWidth: 2, strokeDasharray: "6 4", opacity: source.excluded ? 0.5 : 1 } });
  for (const edge of nativeMaterialDraftEdges(draftReceipts)) {
    if (nodes.some(node => node.id === edge.source) && nodes.some(node => node.id === edge.target)) edges.push({ ...edge, type: "smoothstep", label: edge.excluded ? (zh ? "生成时已排除" : "Excluded at generation") : (zh ? "生成时材料上下文" : "Material context at generation"), style: { stroke: edge.excluded ? "#8a8d94" : "#288b73", strokeWidth: 2, strokeDasharray: "6 4", opacity: edge.excluded ? 0.5 : 1 } });
  }
  for (const source of data.materialSources ?? []) {
    const materialId = `standalone:${source.attachmentId}`, target = `${source.sessionId}:${source.messageId}`;
    if (nodes.some(node => node.id === materialId) && nodes.some(node => node.id === target)) edges.push({ id: `material-source:${materialId}:${target}`, source: materialId, target, type: "smoothstep", label: zh ? "材料来源" : "Material source", style: { stroke: "#288b73", strokeWidth: 2, strokeDasharray: "6 4", opacity: 1 } });
  }
  return <UiProvider className="cv-scope" density="compact" theme={snapshot.theme?.mode ?? "light"} accent={snapshot.theme?.accent ?? "#3978f6"} locale={zh ? "zh-CN" : "en"} style={style}><div className="cv-native-map cv-flow" onDragOver={event => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; } }} onDrop={event => {
    if (!data.canvasId || !event.dataTransfer.files.length) return;
    event.preventDefault(); event.stopPropagation();
    if (busy || uploading.current) return;
    const files = Array.from(event.dataTransfer.files), canvasId = data.canvasId;
    if (files.length > 8 || files.some(file => file.size > 25 * 1024 * 1024)) { setError(zh ? "最多导入 8 个文件，每个不超过 25 MiB。" : "Import up to 8 files, at most 25 MiB each."); return; }
    const position = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
    uploading.current = true; setBusy(true); setError("");
    void Promise.all(files.map(async file => ({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) }))).then(files => frontend().materials.upload(files)).then(attachments => frontend().action("materials.add", JSON.stringify({ canvasId, attachmentIds: attachments.map(item => item.id), ...position }))).catch(cause => setError(String(cause))).finally(() => { uploading.current = false; setBusy(false); });
  }}>
    {data.canvasId && <div className="cv-canvas-manager" ref={managerRef}>
      <button type="button" disabled={busy} onClick={() => setManaging(value => !value)} aria-expanded={managing}><MessageSquare size={15} /><span>{data.canvasTitle}</span><ChevronDown size={14} /></button>
      <button type="button" disabled={busy} title={zh ? "新建画布" : "New canvas"} aria-label={zh ? "新建画布" : "New canvas"} onClick={() => void manage("canvas.create", { title: zh ? "未命名画布" : "Untitled" })}><Plus size={16} /></button>
      <button type="button" disabled={busy} title={zh ? "搜索节点" : "Search nodes"} aria-label={zh ? "搜索节点" : "Search nodes"} onClick={() => { setSearchQuery(""); setSearchOpen(true); }}><Search size={16} /></button>
      <button type="button" disabled={referenceEditingBusy || !history.undoDepth} title={zh ? "撤销" : "Undo"} aria-label={zh ? "撤销" : "Undo"} onClick={() => void manage("display.undo", { canvasId: data.canvasId })}><Undo2 size={16} /></button>
      <button type="button" disabled={referenceEditingBusy || !history.redoDepth} title={zh ? "重做" : "Redo"} aria-label={zh ? "重做" : "Redo"} onClick={() => void manage("display.redo", { canvasId: data.canvasId })}><Redo2 size={16} /></button>
      {data.pendingContinuation && <button type="button" disabled={busy} title={zh ? "取消接续落点" : "Cancel continuation placement"} aria-label={zh ? "取消接续落点" : "Cancel continuation placement"} onClick={() => void manage("continuation.cancel", { canvasId: data.canvasId })}><X size={16} /></button>}
      {managing && <div className="cv-canvas-menu">
        <label><input type="checkbox" checked={data.autoSummarize !== false} disabled={busy} onChange={event => void manage("materials.auto", { canvasId: data.canvasId, enabled: event.target.checked })} />{zh ? "自动摘要" : "Automatic summaries"}</label>
        {recentCanvases.map(canvas => <button key={canvas.id} type="button" disabled={busy} onClick={() => void manage("canvas.select", { canvasId: canvas.id })}><span>{canvas.title}</span>{canvas.id === data.canvasId ? <Check size={14} /> : null}</button>)}
        <button type="button" onClick={() => { setManaging(false); setLibraryQuery(""); setLibraryArchived(false); setLibraryOpen(true); }}><LayoutGrid size={14} />{zh ? "全部画布" : "All canvases"}</button>
        <button type="button" disabled={busy} onClick={() => setRename(data.canvasTitle ?? "")}><Pencil size={14} />{zh ? "重命名" : "Rename"}</button>
        <button type="button" disabled={busy} onClick={() => void manage("canvas.archive", { canvasId: data.canvasId, archived: true })}><Archive size={14} />{zh ? "归档" : "Archive"}</button>
        <button type="button" disabled={busy} onClick={() => setDeleting(true)}><Trash2 size={14} />{zh ? "删除画布" : "Delete canvas"}</button>
        {rename !== null && <form onSubmit={event => { event.preventDefault(); saveRename(); }}><input aria-label={zh ? "画布名称" : "Canvas name"} autoFocus maxLength={200} value={rename} onChange={event => setRename(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); saveRename(); } }} /><button type="button" disabled={busy || !rename.trim()} onClick={saveRename} aria-label={zh ? "保存名称" : "Save name"}><Check size={15} /></button><button type="button" aria-label={zh ? "取消" : "Cancel"} onClick={() => setRename(null)}><X size={15} /></button></form>}
        {deleting && <div><p>{zh ? "删除画布与布局？原生会话仍会保留。" : "Delete this canvas and layout? Native conversations remain."}</p><button disabled={busy} type="button" onClick={() => void manage("canvas.delete", { canvasId: data.canvasId })}><Trash2 size={14} />{zh ? "确认删除" : "Confirm deletion"}</button><button type="button" onClick={() => setDeleting(false)}>{zh ? "取消" : "Cancel"}</button></div>}
      </div>}
    </div>}
    <Dialog open={libraryOpen} onOpenChange={setLibraryOpen} title={zh ? "全部画布" : "All canvases"} icon={<LayoutGrid size={18} />} className="cv-canvas-library" footer={<button className="cv-library-command" type="button" disabled={busy} onClick={() => void manage("canvas.create", { title: zh ? "未命名画布" : "Untitled" })}><Plus size={15} />{zh ? "新建画布" : "New canvas"}</button>}>
      <div className="cv-library-filter"><Search size={15} /><input autoFocus aria-label={zh ? "搜索画布" : "Search canvases"} placeholder={zh ? "搜索画布" : "Search canvases"} value={libraryQuery} onChange={event => setLibraryQuery(event.target.value)} /></div>
      <div className="cv-library-tabs" role="tablist" aria-label={zh ? "画布状态" : "Canvas status"}>
        {[false, true].map(archived => <button type="button" role="tab" id={`cv-library-tab-${archived}`} aria-controls="cv-library-results" tabIndex={libraryArchived === archived ? 0 : -1} aria-selected={libraryArchived === archived} key={String(archived)} onClick={() => setLibraryArchived(archived)} onKeyDown={event => { if (event.key === "ArrowLeft" || event.key === "ArrowRight" || event.key === "Home" || event.key === "End") { event.preventDefault(); const next = event.key === "Home" ? false : event.key === "End" ? true : !archived; setLibraryArchived(next); document.getElementById(`cv-library-tab-${next}`)?.focus(); } }}>{zh ? (archived ? "已归档" : "使用中") : (archived ? "Archived" : "Active")}<span>{catalog.filter(canvas => canvas.archived === archived).length}</span></button>)}
      </div>
      <div className="cv-library-list" role="tabpanel" id="cv-library-results" aria-labelledby={`cv-library-tab-${libraryArchived}`}>
        {libraryCanvases.map(canvas => <div className="cv-library-row" key={canvas.id}>
          <button className="cv-library-open" type="button" disabled={busy} title={canvas.title} onClick={() => void manage("canvas.select", { canvasId: canvas.id })}><MessageSquare size={15} /><span>{canvas.title}<small>{new Date(canvas.updatedAt).toLocaleString(zh ? "zh-CN" : "en")}</small></span>{canvas.id === data.canvasId && <Check size={14} />}</button>
          <button type="button" className="cv-library-command" disabled={busy} title={zh ? (canvas.archived ? "恢复画布" : "归档画布") : (canvas.archived ? "Restore canvas" : "Archive canvas")} aria-label={zh ? (canvas.archived ? "恢复画布" : "归档画布") : (canvas.archived ? "Restore canvas" : "Archive canvas")} onClick={() => void manage("canvas.archive", { canvasId: canvas.id, archived: !canvas.archived })}>{canvas.archived ? <ArchiveRestore size={15} /> : <Archive size={15} />}</button>
        </div>)}
        {!libraryCanvases.length && <p className="cv-library-empty">{zh ? (libraryQuery.trim() ? "没有匹配的画布" : libraryArchived ? "暂无归档画布" : "暂无画布") : (libraryQuery.trim() ? "No matching canvases" : libraryArchived ? "No archived canvases" : "No canvases")}</p>}
      </div>
      {error && <p role="alert" className="cv-error">{error}</p>}
    </Dialog>
    <Dialog open={searchOpen} onOpenChange={setSearchOpen} title={zh ? "搜索节点" : "Search nodes"} icon={<Search size={18} />} className="cv-node-search">
      <div className="cv-library-filter"><Search size={15} /><input autoFocus maxLength={200} aria-label={zh ? "搜索当前画布" : "Search this canvas"} value={searchQuery} onChange={event => setSearchQuery(event.target.value)} onKeyDown={event => {
        if (event.isDefaultPrevented() || event.nativeEvent.isComposing) return;
        if (event.key === "ArrowDown") { event.preventDefault(); document.querySelector<HTMLButtonElement>(".cv-node-search-results button")?.focus(); }
        if (event.key === "Enter" && search.results[0]) { event.preventDefault(); locateSearchResult(search.results[0].turn); }
      }} /></div>
      <p className="cv-search-count" role="status">{zh ? `${search.results.length} / ${search.total} 个节点` : `${search.results.length} / ${search.total} nodes`}</p>
      {((data.transcripts ?? []).some(item => item.omittedMessages > 0) || !!transcript?.omittedMessages || graph.turns.some(turn => turn.truncated)) && <p className="cv-warning">{zh ? "搜索范围不含未载入的历史。" : "Unloaded history is not included in search."}</p>}
      <ul className="cv-node-search-results" onKeyDown={event => {
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
        const buttons = Array.from(event.currentTarget.querySelectorAll("button")), index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        if (index < 0) return;
        event.preventDefault();
        const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
        buttons[next]?.focus();
      }}>{search.results.map(result => <li key={turnKey(result.turn)}><button type="button" disabled={busy} onClick={() => locateSearchResult(result.turn)}>
        {result.turn.running ? <LoaderCircle size={16} className="cv-spin" /> : <MessageSquare size={16} />}
        <span><strong>{result.title || (zh ? "附件问题" : "Attachment question")}</strong><small>{result.excerpt}</small></span>
        <ChevronRight size={16} />
      </button></li>)}</ul>
      {!search.total && <p className="cv-library-empty">{zh ? "没有匹配的节点" : "No matching nodes"}</p>}
    </Dialog>
    {error && <div role="alert" className="cv-error">{error}</div>}
    {busy && uploading.current && <div role="status" className="cv-warning">{zh ? "正在导入材料…" : "Importing materials…"}</div>}
    {selectedNodes.length > 1 && <div className="cv-reference-tools">
      <span>{zh ? `已选 ${selectedNodes.length} 个节点` : `${selectedNodes.length} nodes selected`}</span>
      <button type="button" disabled={busy || !selectionSources} title={zh ? "基于所选节点提问" : "Ask about selected nodes"} aria-label={zh ? "基于所选节点提问" : "Ask about selected nodes"} onClick={() => void stageSelection()}><MessageSquare size={15} /></button>
      <button type="button" title={zh ? "清除节点选择" : "Clear node selection"} aria-label={zh ? "清除节点选择" : "Clear node selection"} onClick={() => setNodes(current => current.map(node => ({ ...node, selected: false })))}><X size={15} /></button>
    </div>}
    {selectedDraftEdge && <div className="cv-reference-tools">
      <select aria-label={zh ? "草稿引用范围" : "Draft reference scope"} value={selectedDraftEdge.source.depth} disabled={busy || referenceSaving || selectedDraftEdge.source.source.startsWith("standalone:")} onChange={event => void patchDraft(selectedDraftEdge.draft, { sources: selectedDraftEdge.draft.sources.map(source => source === selectedDraftEdge.source ? { ...source, depth: event.target.value as "node" | "full" } : source) })}><option value="node">{zh ? "仅该节点" : "This node"}</option><option value="full">{zh ? "完整上游" : "Full ancestry"}</option></select>
      <label><input type="checkbox" disabled={busy || referenceSaving} checked={!selectedDraftEdge.source.excluded} onChange={event => void patchDraft(selectedDraftEdge.draft, { sources: selectedDraftEdge.draft.sources.map(source => source === selectedDraftEdge.source ? { ...source, excluded: !event.target.checked } : source) })} />{zh ? "参与上下文" : "Include in context"}</label>
      <button type="button" disabled={busy || referenceSaving} title={zh ? "删除草稿输入边" : "Delete draft input edge"} aria-label={zh ? "删除草稿输入边" : "Delete draft input edge"} onClick={() => { void patchDraft(selectedDraftEdge.draft, { sources: selectedDraftEdge.draft.sources.filter(source => source !== selectedDraftEdge.source) }); setSelectedDraftReference(null); }}><Trash2 size={15} /></button>
      <button type="button" aria-label={zh ? "关闭引用设置" : "Close reference settings"} onClick={() => setSelectedDraftReference(null)}><X size={15} /></button>
    </div>}
    {selectedEdge && <div className="cv-reference-tools">
      <select aria-label={zh ? "引用范围" : "Reference scope"} value={selectedEdge.depth} disabled={selectedReferenceBusy} onChange={event => void saveReferences(editableReferences.map(edge => edge === selectedEdge ? { ...edge, depth: event.target.value as "node" | "full" } : edge))}><option value="node">{zh ? "仅该节点" : "This node"}</option><option value="full">{zh ? "完整上游" : "Full ancestry"}</option></select>
      <label><input type="checkbox" disabled={selectedReferenceBusy} checked={!selectedEdge.excluded} onChange={event => void saveReferences(editableReferences.map(edge => edge === selectedEdge ? { ...edge, excluded: !event.target.checked } : edge))} />{zh ? "参与上下文" : "Include in context"}</label>
      <button type="button" disabled={selectedReferenceBusy || (!!selectedStructural && !selectedOverride)} title={selectedStructural ? (zh ? "恢复默认上下文" : "Restore default context") : (zh ? "删除引用" : "Delete reference")} aria-label={selectedStructural ? (zh ? "恢复默认上下文" : "Restore default context") : (zh ? "删除引用" : "Delete reference")} onClick={() => { void saveReferences(references.filter(edge => edge !== selectedOverride)); setSelectedReference(null); }}>{selectedStructural ? <Undo2 size={15} /> : <Trash2 size={15} />}</button>
      <button type="button" aria-label={zh ? "关闭引用设置" : "Close reference settings"} onClick={() => setSelectedReference(null)}><X size={15} /></button>
    </div>}
    {data.warnings?.map(warning => <div role="status" className="cv-warning" key={warning}>{zh && warning.includes("History is unavailable") ? "有一段历史会话已不可用（可能已删除或移到其他项目），画布已跳过该会话。" : warning}</div>)}
    {!!transcript?.omittedMessages && <div role="status" className="cv-warning">{zh ? "部分历史未在画布展示，请查看原生会话。" : "Some history is not shown; consult the native conversation."}</div>}
    <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} onNodeClick={(_event, node) => {
      if (_event.shiftKey || _event.ctrlKey || _event.metaKey) return;
      if (node.type === "draft") editDraft(node.data.draft);
      if (node.type === "turn") void frontend().focusConversationMessage(node.data.turn.id, node.data.turn.sessionId, "select").catch(cause => setError(String(cause)));
    }} multiSelectionKeyCode={["Shift", "Control", "Meta"]} nodesConnectable={!!data.canvasId && !busy && !referenceSaving} onConnectEnd={(event, connection) => {
      if (connection.isValid || busy || !data.canvasId || connection.fromHandle?.type !== "source" || !connection.fromNode) return;
      const target = event.target as HTMLElement;
      const targetNode = target.closest?.(".react-flow__node");
      if (targetNode) {
        const targetId = targetNode.getAttribute("data-id");
        if (targetId && addDraftSource(targetId, connection.fromNode.id)) return;
        if (connection.fromNode.id.startsWith("standalone:")) { setError(zh ? "请将材料连接到待发送草稿。" : "Connect materials to an unsent draft."); return; }
        if (targetId && targetId !== connection.fromNode.id && graph.turns.some(turn => turnKey(turn) === targetId)) {
          void saveReferences([...references, { source: connection.fromNode.id, target: targetId, depth: "node", excluded: false }]);
        }
        return;
      }
      if (!target.closest?.(".react-flow__pane")) return;
      const turn = graph.turns.find(item => turnKey(item) === connection.fromNode!.id);
      const material = data.materials?.find(item => `standalone:${item.attachmentId}` === connection.fromNode!.id);
      if ((!turn && !material) || turn?.running) return;
      const sourceId = turn ? turnKey(turn) : `standalone:${material!.attachmentId}`;
      const point = "changedTouches" in event ? event.changedTouches[0]! : event;
      const position = flow.screenToFlowPosition({ x: point.clientX, y: point.clientY });
      setBusy(true);
      const draftId = crypto.randomUUID();
      void frontend().action("drafts.create", JSON.stringify({ canvasId: data.canvasId, draftId, ...position, sources: [{ source: sourceId, depth: "full", excluded: false }] })).then(() => editDraft({ id: draftId, revision: 0, ...position, sources: [] })).catch(cause => setError(String(cause))).finally(() => setBusy(false));
    }} onConnect={connection => {
      if (!connection.source || !connection.target || addDraftSource(connection.target, connection.source)) return;
      if (connection.source.startsWith("standalone:")) { setError(zh ? "请将材料连接到待发送草稿。" : "Connect materials to an unsent draft."); return; }
      void saveReferences([...references, { source: connection.source, target: connection.target, depth: "node", excluded: false }]);
    }} onEdgeClick={(_event, edge) => { setSelectedReference(edge.id.startsWith("reference:") ? edge.id.slice(10) : graph.edges.some(item => item.id === edge.id) ? referenceKey(edge) : null); setSelectedDraftReference(edge.id.startsWith("draft-reference:") ? edge.id : null); }} onPaneClick={() => { setSelectedReference(null); setSelectedDraftReference(null); }} onNodeDoubleClick={(_event, node) => { if (node.type === "turn") focus(node.data.turn); }} onNodesChange={changes => setNodes(current => applyNodeChanges(changes, current))} onNodeDragStop={(_event, node) => {
      if (node.type === "draft") { void patchDraft(node.data.draft, { x: node.position.x, y: node.position.y }).finally(() => setMovingDraft(null)); return; }
      const next = nodes.map(item => item.id === node.id ? node : item);
      void saveDisplay("positions", next.filter(item => item.type !== "draft").map(item => ({ id: item.id, x: item.position.x, y: item.position.y })));
    }} onNodeDragStart={(_event, node) => { if (node.type === "draft") { setMovingDraft(node.data.draft.id); void frontend().layoutComposerDraft(null); } }} defaultViewport={viewport} onMoveStart={() => { initialFraming.current = true; setViewportMoving(true); void frontend().layoutComposerDraft(null); }} onMoveEnd={(_event, value) => { setViewportMoving(false); if (data.canvasId) void saveDisplay("viewport", value); }} minZoom={0.2} maxZoom={2} colorMode={snapshot.theme?.mode ?? "light"} deleteKeyCode={null}>
      <Background gap={24} size={1} />
      <Controls showInteractive={false} fitViewOptions={{ padding: 0.35, maxZoom: 1 }} />
      <MiniMap pannable zoomable onClick={(_event, point) => { void flow.setCenter(point.x, point.y, { zoom: flow.getZoom() }); }} ariaLabel={zh ? "画布缩略图" : "Canvas minimap"} nodeColor={node => node.type === "material" ? "#16a085" : "#6686d9"} maskColor={snapshot.theme?.mode === "dark" ? "#10121499" : "#e8ebef99"} style={{ width: 160, height: 110 }} />
    </ReactFlow>
  </div></UiProvider>;
}
