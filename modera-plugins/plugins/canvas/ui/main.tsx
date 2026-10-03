import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ReactFlow, ReactFlowProvider, Background, Controls, MiniMap, Handle, Position, applyNodeChanges, useReactFlow, type Node, type NodeProps, type Connection } from "@xyflow/react";
import { frontend, mountPlugin, usePluginSnapshot } from "@modera/plugin-sdk/react";
import { Button, Combobox, Dialog, Input, Textarea, Tabs, TabsList, TabsTrigger, Tooltip, UiProvider } from "@modera/ui";
import { AlertCircle, ArrowUpRight, Check, ChevronDown, ChevronUp, Download, FileText, GitBranch, History, LoaderCircle, Merge, MessageCircle, Pencil, Play, Plus, Redo2, RefreshCw, Settings2, Square, StickyNote, Trash2, Undo2, Upload, Workflow, X, Eye, EyeOff } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { CanvasData, CanvasDocument, CanvasExecutionView, CanvasNode, CanvasPreview } from "../src/types";
import "@xyflow/react/dist/style.css";
import "@modera/ui/styles.css";
import "./style.css";
import { NativeCanvas } from "./native";

type Translate = (cn: string, en: string) => string;
type FlowData = { node: CanvasNode; run?: CanvasExecutionView; stale: boolean; zh: boolean; busy: boolean; editingDisabled: boolean; edit(): void; collapse(): void; conversation(): void };
type FlowNode = Node<FlowData, "thought">;
const runActive = (run?: CanvasExecutionView) => run && ["starting", "running"].includes(run.state);
function Icon({ label, icon: Symbol, onClick, disabled, active }: { label: string; icon: typeof Plus; onClick(): void; disabled?: boolean; active?: boolean }) {
  return <Tooltip content={label}><Button variant="quiet" size="icon" aria-label={label} aria-pressed={active} disabled={disabled} onClick={onClick}><Symbol size={16} aria-hidden /></Button></Tooltip>;
}
function Notice({ text }: { text?: string }) { return text ? <div className="cv-error" role="alert"><AlertCircle size={15} aria-hidden /><span>{text}</span></div> : null; }
function Prose({ text }: { text: string }) { return <div className="cv-prose"><ReactMarkdown remarkPlugins={[remarkGfm]} components={{ img: ({ alt }) => <span>{alt ?? "Image"}</span>, a: ({ children }) => <span>{children}</span> }}>{text}</ReactMarkdown></div>; }
function ThoughtNode({ data, selected }: NodeProps<FlowNode>) {
  const { node, run, stale, zh } = data, t: Translate = (cn, en) => zh ? cn : en;
  const Symbol = node.kind === "question" ? MessageCircle : node.kind === "note" ? StickyNote : FileText;
  const text = runActive(run) ? run!.text || node.body : node.answer || node.body;
  return <article className={`cv-node ${node.kind}${selected ? " selected" : ""}${node.excluded ? " excluded" : ""}${node.collapsed ? " collapsed" : ""}`} aria-label={node.title}>
    <Handle type="target" position={Position.Left} aria-label={t("输入连接", "Input connection")} />
    <header><Symbol size={15} aria-hidden /><strong>{node.title}</strong><span className="nodrag"><Icon label={t("编辑节点", "Edit node")} icon={Pencil} onClick={data.edit} disabled={data.editingDisabled} /><Icon label={node.collapsed ? t("展开", "Expand") : t("折叠", "Collapse")} icon={node.collapsed ? ChevronDown : ChevronUp} onClick={data.collapse} disabled={data.busy} /></span></header>
    {!node.collapsed && <div className="cv-node-content">{text ? <Prose text={text.slice(0, 1200)} /> : <span className="cv-muted">{t("未生成", "Not generated")}</span>}</div>}
    <footer>{node.excluded ? <span><EyeOff size={12} />{t("已排除", "Excluded")}</span> : stale ? <span className="cv-warning"><RefreshCw size={12} />{t("上下文已变更", "Context changed")}</span> : run?.waitingForInput ? <button className="cv-wait nodrag" onClick={data.conversation}><MessageCircle size={12} />{t("等待确认", "Awaiting input")}</button> : runActive(run) ? <span><LoaderCircle size={12} className="cv-spin" />{t("执行中", "Running")}</span> : run ? <span>{run.state === "completed" ? <Check size={12} /> : <AlertCircle size={12} />}{run.state === "completed" ? t("已完成", "Completed") : run.state}</span> : <span>{node.origin ? t("历史摘录", "Historical excerpt") : t("草稿", "Draft")}</span>}{run?.target?.sessionId && <button className="cv-chat-link nodrag" aria-label={t("打开对话", "Open conversation")} onClick={data.conversation}><ArrowUpRight size={14} /></button>}</footer>
    <Handle type="source" position={Position.Right} aria-label={t("输出连接", "Output connection")} />
  </article>;
}
const nodeTypes = { thought: ThoughtNode };

function ModelPicker({ value, data, disabled, change, t }: { value?: CanvasDocument["selection"]; data: CanvasData; disabled: boolean; change(value?: CanvasDocument["selection"]): void; t: Translate }) {
  const key = value ? JSON.stringify([value.profileId, value.model]) : "";
  const options = data.models.flatMap(group => group.models.map(model => ({ value: JSON.stringify([group.profileId, model]), label: model, group: group.name })));
  const efforts = value ? data.models.find(item => item.profileId === value.profileId)?.efforts?.[value.model] ?? ["none", "minimal", "low", "medium", "high", "xhigh"] as const : [];
  return <><Combobox size="small" label={t("执行模型", "Execution model")} value={key} options={[{ value: "", label: t("继承模型", "Inherit model") }, ...options]} disabled={disabled} onValueChange={next => {
    if (!next) { change(); return; }
    const [profileId, model] = JSON.parse(next) as [string, string], allowed = data.models.find(item => item.profileId === profileId)?.efforts?.[model] ?? ["medium"];
    change({ profileId, model, reasoningEffort: allowed.includes("medium") ? "medium" : allowed[0] ?? "none" });
  }} /><Combobox size="small" label={t("思考强度", "Reasoning")} value={value?.reasoningEffort ?? ""} options={efforts.length ? efforts.map(value => ({ value, label: value })) : [{ value: "", label: t("继承", "Inherit") }]} disabled={disabled || !value} onValueChange={effort => { if (value) change({ ...value, reasoningEffort: effort as typeof value.reasoningEffort }); }} /></>;
}

function CanvasApp() {
  const { snapshot, error: loadError } = usePluginSnapshot();
  const [local, setLocal] = useState<typeof snapshot>();
  const live = useRef<typeof snapshot>(undefined);
  useEffect(() => { if (snapshot) { setLocal(snapshot); live.current = snapshot; } }, [snapshot]);
  const data = local?.view.data as CanvasData | undefined;
  const zh = local?.locale?.startsWith("zh") ?? true, t: Translate = (cn, en) => zh ? cn : en;
  const [nodeId, setNodeId] = useState(""), [edgeId, setEdgeId] = useState(""), [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [pendingEdit, setPendingEdit] = useState("");
  const requestedFocus = useRef("");
  const [linkKind, setLinkKind] = useState<"structure" | "reference">("structure");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const working = useRef(false), importing = useRef<HTMLInputElement>(null);
  const [dialog, setDialog] = useState<"new" | "rename" | "settings" | "history" | "delete" | null>(null), [title, setTitle] = useState("");
  const [editor, setEditor] = useState<CanvasNode | null>(null), [parents, setParents] = useState<string[]>([]);
  const [roleId, setRoleId] = useState("explorer"), [selection, setSelection] = useState<CanvasDocument["selection"]>();
  const document = data?.documents[0];
  const node = data?.focusedNode?.id === nodeId ? data.focusedNode : undefined;
  const edge = document?.edges.find(item => item.id === edgeId);
  const active = document?.runs.find(run => runActive(run));
  const run = document?.runs.filter(run => run.nodeId === nodeId).at(-1), preview = data?.previews[nodeId];
  const [flowNodes, setFlowNodes] = useState<FlowNode[]>([]);
  const flow = useReactFlow<FlowNode>(), dragging = useRef(false);
  const selectionChanged = useCallback(({ nodes }: { nodes: FlowNode[] }) => {
    const ids = nodes.map(node => node.id).sort();
    setSelectedIds(previous => previous.join("\0") === ids.join("\0") ? previous : ids);
  }, []);
  useEffect(() => { void frontend().ready().catch(cause => setError(String(cause))); }, []);
  useEffect(() => { setNodeId(""); setEdgeId(""); setEditor(null); setDialog(null); setError(""); }, [data?.projectId]);
  useEffect(() => { setNodeId(""); setEdgeId(""); setSelectedIds([]); setPendingEdit(""); requestedFocus.current = ""; }, [document?.id]);
  async function act(id: string, payload: unknown = {}) {
    if (working.current) return false;
    working.current = true; setBusy(true); setError("");
    try {
      const next = await frontend().action(id, JSON.stringify(payload)); live.current = next; setLocal(next); return true;
    } catch (cause) { setError(String(cause)); return false; }
    finally { working.current = false; setBusy(false); }
  }
  const payload = (extra: Record<string, unknown> = {}) => ({ canvasId: document?.id, revision: document?.revision, ...extra });
  const openConversation = (id?: string) => { if (id) void frontend().openConversation(id).catch(cause => setError(String(cause))); };
  const updateNode = (node: CanvasNode) => void act("node", payload({ node }));
  useEffect(() => {
    if (!document || !nodeId || busy || data?.focusedNode?.id === nodeId) return;
    const key = `${document.id}:${nodeId}`;
    if (requestedFocus.current === key) return;
    requestedFocus.current = key;
    void act("focus", { canvasId: document.id, nodeId });
  }, [document?.id, nodeId, busy, data?.focusedNode?.id]);
  useEffect(() => {
    if (!pendingEdit || !node || node.id !== pendingEdit || busy || active) return;
    setParents([]); setEditor(structuredClone(node)); setPendingEdit("");
  }, [pendingEdit, node, busy, active]);
  const editNode = (id: string) => { setNodeId(id); setEdgeId(""); setPendingEdit(id); };
  useEffect(() => {
    if (dragging.current) return;
    setFlowNodes(current => (document?.nodes ?? []).map(node => ({ id: node.id, position: node.position, type: "thought", selected: current.find(item => item.id === node.id)?.selected ?? false,
      data: { node, run: document?.runs.filter(run => run.nodeId === node.id).at(-1), stale: data?.staleNodeIds.includes(node.id) ?? false, zh, busy, editingDisabled: busy || !!active,
        edit: () => editNode(node.id), collapse: () => void act("display", payload({ nodeId: node.id, collapsed: !node.collapsed })),
        conversation: () => openConversation(document?.runs.filter(run => run.nodeId === node.id).at(-1)?.target?.sessionId),
      } })),
    );
  }, [document, data?.staleNodeIds, zh, busy]);
  useEffect(() => { if (document?.id) requestAnimationFrame(() => void flow.fitView({ padding: 0.2, maxZoom: 1 })); }, [document?.id]);
  const flowEdges = useMemo(() => (document?.edges ?? []).map(edge => ({ id: edge.id, source: edge.source, target: edge.target,
    selected: edge.id === edgeId, label: edge.kind === "reference" ? t("引用", "Reference") : undefined,
    style: { stroke: edge.excluded ? "#a0a0a0" : edge.kind === "reference" ? "#20917a" : "#5677bc", strokeWidth: 2, strokeDasharray: edge.kind === "reference" || edge.excluded ? "6 5" : undefined, opacity: edge.excluded ? 0.4 : 1 },
  })), [document?.edges, edgeId, zh]);
  function newNode(kind: CanvasNode["kind"], parentIds: string[] = []) {
    if (!document) return;
    const parent = document.nodes.find(node => node.id === parentIds[0]);
    const center = flow.screenToFlowPosition({ x: innerWidth / 2, y: innerHeight / 2 });
    setParents(parentIds);
    setEditor({ id: crypto.randomUUID(), kind, title: "", body: "", answer: "", position: parent ? { x: parent.position.x + 370, y: parent.position.y + 70 } : center,
      excluded: false, collapsed: false, roleId: "" });
  }
  function connect(connection: Connection) {
    if (!document || busy || active) return;
    void act("edge", payload({ edge: { id: crypto.randomUUID(), source: connection.source, target: connection.target, kind: linkKind, depth: "node", order: document.edges.filter(edge => edge.target === connection.target).length, excluded: false } }));
  }
  const openSettings = () => { setSelection(document?.selection); setRoleId(document?.roleId ?? "explorer"); setDialog("settings"); };
  async function download() {
    if (!document || working.current) return;
    working.current = true; setBusy(true); setError("");
    try {
      const parts: string[] = [];
      let offset = 0;
      do {
        const next = await frontend().action("export", JSON.stringify({ canvasId: document.id, revision: document.revision, offset }));
        const part = (next.view.data as CanvasData).exportPart;
        if (!part || part.canvasId !== document.id || part.revision !== document.revision || part.offset !== offset) throw new Error("Canvas export changed; retry");
        parts.push(part.text);
        if (part.nextOffset === null) break;
        if (part.nextOffset <= offset) throw new Error("Invalid export continuation");
        offset = part.nextOffset;
      } while (true);
      const url = URL.createObjectURL(new Blob(parts, { type: "application/json" }));
      const anchor = window.document.createElement("a"); anchor.href = url; anchor.download = "thought-canvas.json"; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) { setError(String(cause)); }
    finally { working.current = false; setBusy(false); }
  }
  const style = Object.fromEntries(Object.entries(local?.theme?.colors ?? {}).filter(([, value]) => value !== undefined).map(([key, value]) => [`--mu-${key}`, value])) as CSSProperties;
  const roles = data?.roles.filter(role => role.enabled).map(role => ({ value: role.id, label: role.name })) ?? [];
  return <UiProvider className="cv-scope" density="compact" theme={local?.theme?.mode ?? "light"} accent={local?.theme?.accent ?? "#3978f6"} locale={zh ? "zh-CN" : "en"} style={style}>
    <main className="cv-page" aria-busy={busy}>
      <header className="cv-header"><Workflow size={21} aria-hidden /><h1>{t("思维画布", "Thought canvas")}</h1><Combobox className="cv-canvas-picker" size="small" label={t("画布", "Canvas")} value={document?.id ?? ""} disabled={busy} options={(data?.canvases ?? []).map(item => ({ value: item.id, label: item.title }))} onValueChange={canvasId => void act("select", { canvasId })} />
        <div className="cv-header-actions"><Icon label={t("新建画布", "New canvas")} icon={Plus} disabled={busy || !data} onClick={() => { setTitle(""); setDialog("new"); }} /><Icon label={t("重命名画布", "Rename canvas")} icon={Pencil} disabled={!document || busy} onClick={() => { setTitle(document!.title); setDialog("rename"); }} /><Icon label={t("导入画布", "Import canvas")} icon={Upload} disabled={busy} onClick={() => importing.current?.click()} /><Icon label={t("导出画布", "Export canvas")} icon={Download} disabled={!document} onClick={download} /><Icon label={t("删除画布", "Delete canvas")} icon={Trash2} disabled={!document || busy || !!active} onClick={() => setDialog("delete")} /></div>
      </header>
      <Notice text={error || loadError || data?.error} />
      <div className="cv-toolbar"><Icon label={t("新建问题", "New question")} icon={MessageCircle} disabled={!document || busy || !!active} onClick={() => newNode("question")} /><Icon label={t("新建笔记", "New note")} icon={StickyNote} disabled={!document || busy || !!active} onClick={() => newNode("note")} /><Icon label={t("新建资料", "New material")} icon={FileText} disabled={!document || busy || !!active} onClick={() => newNode("material")} /><span className="cv-divider" /><Icon label={t("展开支线", "Branch question")} icon={GitBranch} disabled={!node || busy || !!active} onClick={() => newNode("question", [nodeId])} /><Icon label={t("汇总所选节点", "Merge selected nodes")} icon={Merge} disabled={selectedIds.length < 2 || busy || !!active} onClick={() => newNode("question", selectedIds)} /><span className="cv-divider" /><Tabs size="small" variant="segment" value={linkKind} onValueChange={value => setLinkKind(value as typeof linkKind)}><TabsList aria-label={t("连接类型", "Connection type")}><TabsTrigger value="structure">{t("对话", "Conversation")}</TabsTrigger><TabsTrigger value="reference">{t("引用", "Reference")}</TabsTrigger></TabsList></Tabs><span className="cv-toolbar-spacer" /><Icon label={t("撤销", "Undo")} icon={Undo2} disabled={!document?.undoDepth || busy || !!active} onClick={() => void act("undo", payload())} /><Icon label={t("重做", "Redo")} icon={Redo2} disabled={!document?.redoDepth || busy || !!active} onClick={() => void act("redo", payload())} /><Icon label={t("导入历史", "Import history")} icon={History} disabled={!document || busy || !!active} onClick={() => { setDialog("history"); void act("history"); }} /><Icon label={t("画布设置", "Canvas settings")} icon={Settings2} disabled={!document || busy || !!active} onClick={openSettings} /></div>
      <div className="cv-workspace">
        <section className="cv-flow" aria-label={t("对话图", "Conversation graph")}>
          <ReactFlow<FlowNode> nodes={flowNodes} edges={flowEdges} nodeTypes={nodeTypes} onNodesChange={changes => setFlowNodes(current => applyNodeChanges(changes, current))} onConnect={connect}
            onNodeClick={(_event, node) => { requestedFocus.current = ""; setNodeId(node.id); setEdgeId(""); }} onNodeDoubleClick={(_event, node) => { if (!active) editNode(node.id); }}
            onEdgeClick={(_event, edge) => { setEdgeId(edge.id); setNodeId(""); }} onPaneClick={() => { setNodeId(""); setEdgeId(""); }}
            onSelectionChange={selectionChanged} onNodeDragStart={() => { dragging.current = true; }}
            onNodeDragStop={(_event, _node, nodes) => { dragging.current = false; void act("positions", payload({ positions: nodes.map(node => ({ id: node.id, position: node.position })) })); }}
            nodesConnectable={!busy && !active} nodesDraggable={!busy} zoomOnDoubleClick={false} deleteKeyCode={null} minZoom={0.15} maxZoom={1.8} fitView proOptions={{ hideAttribution: false }} colorMode={local?.theme?.mode ?? "light"}>
            <Background color={local?.theme?.mode === "dark" ? "#4b4b4b" : "#cecece"} gap={24} size={1} /><Controls showInteractive={false} /><MiniMap<FlowNode> pannable zoomable nodeColor={node => node.data.node.kind === "note" ? "#d6af43" : node.data.node.kind === "material" ? "#3ba88f" : "#7798d0"} />
          </ReactFlow>
          {!document && <div className="cv-empty"><Workflow size={40} strokeWidth={1.3} aria-hidden /><h2>{data ? t("暂无画布", "No canvases") : t("正在加载", "Loading")}</h2><Button variant="primary" disabled={!data || busy} onClick={() => { setTitle(""); setDialog("new"); }}><Plus size={15} />{t("新建画布", "New canvas")}</Button></div>}
          {document && !document.nodes.length && <div className="cv-empty"><MessageCircle size={32} aria-hidden /><h2>{t("暂无节点", "No nodes")}</h2><Button variant="outline" disabled={busy} onClick={() => newNode("question")}><Plus size={15} />{t("新建问题", "New question")}</Button></div>}
        </section>
        {(node || edge) && <aside className="cv-inspector" aria-label={t("详情", "Details")}><header><h2>{node?.title ?? t("连接", "Connection")}</h2><Icon label={t("关闭详情", "Close details")} icon={X} onClick={() => { setNodeId(""); setEdgeId(""); }} /></header>
          {edge && document && <><Combobox label={t("连接类型", "Connection type")} value={edge.kind} disabled={busy || !!active} options={[{ value: "structure", label: t("对话", "Conversation") }, { value: "reference", label: t("引用", "Reference") }]} onValueChange={kind => void act("edge", payload({ edge: { ...edge, kind } }))} />{edge.kind === "reference" && <Combobox label={t("引用范围", "Reference depth")} value={edge.depth} disabled={busy || !!active} options={[{ value: "node", label: t("单个节点", "Node only") }, { value: "full", label: t("上游对话", "Upstream conversation") }]} onValueChange={depth => void act("edge", payload({ edge: { ...edge, depth } }))} />}<Input label={t("输入顺序", "Input order")} value={String(edge.order)} onChange={value => { if (/^\d+$/.test(value)) void act("edge", payload({ edge: { ...edge, order: Number(value) } })); }} disabled={busy || !!active} /><div className="cv-row"><Icon label={edge.excluded ? t("包含连接", "Include connection") : t("排除连接", "Exclude connection")} icon={edge.excluded ? Eye : EyeOff} disabled={busy || !!active} onClick={() => void act("edge", payload({ edge: { ...edge, excluded: !edge.excluded } }))} /><Icon label={t("删除连接", "Delete connection")} icon={Trash2} disabled={busy || !!active} onClick={() => void act("removeEdge", payload({ edgeId }))} /></div></>}
          {node && <><div className="cv-row"><Icon label={t("编辑节点", "Edit node")} icon={Pencil} disabled={busy || !!active} onClick={() => { setParents([]); setEditor(structuredClone(node)); }} /><Icon label={node.excluded ? t("包含节点", "Include node") : t("排除节点", "Exclude node")} icon={node.excluded ? Eye : EyeOff} disabled={busy || !!active} onClick={() => updateNode({ ...node, excluded: !node.excluded })} /><Icon label={t("删除节点", "Delete node")} icon={Trash2} disabled={busy || !!active} onClick={() => void act("removeNode", payload({ nodeId }))} /><span className="cv-toolbar-spacer" />{node.origin && <Icon label={t("打开来源对话", "Open source conversation")} icon={ArrowUpRight} onClick={() => openConversation(node.origin?.sessionId)} />}</div>
            {data?.staleNodeIds.includes(nodeId) && <div className="cv-warning">{t("上下文已变更", "Context changed")}</div>}
            <Prose text={node.body} />{node.answer && <section><h3>{t("回答", "Answer")}</h3><Prose text={node.answer} /></section>}
            {run && <section className="cv-run"><h3>{run.roleName}</h3><span>{run.waitingForInput ? t("等待确认", "Awaiting input") : run.state}</span>{run.text && runActive(run) && <Prose text={run.text} />}<Notice text={run.error} />{run.truncated && <Notice text={t("结果已截断，请查看原始会话。", "Result truncated; open the original conversation.")} />}{run.tools.map(tool => <div className="cv-tool" key={tool.id}>{tool.title}</div>)}<div className="cv-row">{run.target?.sessionId && <Button size="small" variant={run.waitingForInput ? "primary" : "outline"} onClick={() => openConversation(run.target?.sessionId)}><MessageCircle size={14} />{run.waitingForInput ? t("前往确认", "Answer in conversation") : t("打开对话", "Open conversation")}</Button>}{runActive(run) && <Icon label={t("停止", "Stop")} icon={Square} disabled={busy || !run.runId} onClick={() => void act("stop", payload())} />}</div>{run.context && <span className="cv-audit">{t("输入快照", "Input snapshot")}: {run.context.hash.slice(0, 16)}</span>}</section>}
            {node.kind === "question" && preview && <ContextPreview preview={preview} t={t} />}
            {node.kind === "question" && <Button className="cv-generate" variant="primary" disabled={busy || !!active || node.excluded || !preview || !!preview.warnings.length || !data?.executionAvailable} onClick={() => void act("generate", payload({ nodeId, hash: preview?.hash }))}><Play size={14} />{node.answer ? t("重新生成", "Regenerate") : t("生成回答", "Generate answer")}</Button>}
          </>}
        </aside>}
      </div>
      <footer className="cv-status"><span>{document?.nodes.length ?? 0} {t("节点", "nodes")} · {document?.edges.length ?? 0} {t("连接", "connections")}</span><span>{document?.selection?.model ?? data?.roles.find(role => role.id === document?.roleId)?.selection?.model ?? t("未选择模型", "No model selected")}</span>{document && !data?.models.length && <button onClick={() => void frontend().openSettings().catch(cause => setError(String(cause)))}>{t("配置模型", "Configure model")}</button>}{active?.waitingForInput && <button onClick={() => openConversation(active.target?.sessionId)}>{t("前往确认", "Answer in conversation")}</button>}</footer>
    </main>
    <input ref={importing} className="cv-file" type="file" accept="application/json,.json" aria-label={t("导入画布文件", "Import canvas file")} onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void (async () => { try { if (file.size > 2000000) throw new Error(t("文件过大", "File exceeds import budget")); const bundle = JSON.parse(await file.text()); await act("import", { bundle }); } catch (cause) { setError(String(cause)); } })(); }} />
    <Dialog className="cv-dialog" open={dialog === "new" || dialog === "rename"} title={dialog === "new" ? t("新建画布", "New canvas") : t("重命名画布", "Rename canvas")} onOpenChange={open => { if (!open && !busy) setDialog(null); }} footer={<><Button variant="quiet" disabled={busy} onClick={() => setDialog(null)}>{t("取消", "Cancel")}</Button><Button variant="primary" disabled={busy || !title.trim()} onClick={() => void act(dialog === "new" ? "create" : "rename", dialog === "new" ? { title } : payload({ title })).then(ok => { if (ok) setDialog(null); })}>{t("保存", "Save")}</Button></>}><Input label={t("名称", "Name")} value={title} onChange={setTitle} maxLength={200} /><Notice text={error} /></Dialog>
    {data && <Dialog className="cv-dialog" open={dialog === "settings"} title={t("画布设置", "Canvas settings")} onOpenChange={open => { if (!open && !busy) setDialog(null); }} footer={<Button variant="primary" disabled={busy} onClick={() => void act("settings", payload({ roleId, selection })).then(ok => { if (ok) setDialog(null); })}>{t("保存", "Save")}</Button>}><Combobox label={t("默认角色", "Default role")} value={roleId} options={roles} onValueChange={setRoleId} disabled={busy} /><ModelPicker value={selection} data={data} disabled={busy} change={setSelection} t={t} /><Notice text={error} /></Dialog>}
    <Dialog className="cv-dialog" open={dialog === "history"} title={t("导入历史", "Import history")} onOpenChange={open => { if (!open && !busy) setDialog(null); }}><Notice text={error} />{busy && <LoaderCircle className="cv-spin" size={18} />}{data?.history?.conversations.map(item => <div className="cv-history" key={item.id}><span>{item.title}</span><Icon label={t("导入此会话", "Import conversation")} icon={Plus} disabled={busy} onClick={() => void act("importHistory", payload({ sessionId: item.id })).then(ok => { if (ok) setDialog(null); })} /></div>)}{data?.history?.nextCursor && <Button disabled={busy} onClick={() => void act("history", { cursor: data.history?.nextCursor })}>{t("下一页", "Next page")}</Button>}{data?.history && !data.history.conversations.length && <p>{t("暂无会话", "No conversations")}</p>}</Dialog>
    <Dialog className="cv-dialog" open={dialog === "delete"} title={t("删除画布", "Delete canvas")} description={t("画布会被删除，原始会话不受影响。", "The canvas will be removed. Original conversations remain.")} onOpenChange={open => { if (!open && !busy) setDialog(null); }} footer={<Button variant="primary" disabled={busy} onClick={() => void act("delete", payload()).then(ok => { if (ok) { setDialog(null); } })}><Trash2 size={14} />{t("删除", "Delete")}</Button>}><p>{document?.title}</p><Notice text={error} /></Dialog>
    {data && editor && <Dialog className="cv-dialog" open title={parents.length ? t("展开问题", "Branch question") : t("编辑节点", "Edit node")} onOpenChange={open => { if (!open && !busy) setEditor(null); }} footer={<><Button variant="quiet" disabled={busy} onClick={() => setEditor(null)}>{t("取消", "Cancel")}</Button><Button variant="primary" disabled={busy || !editor.title.trim()} onClick={() => void act(parents.length ? "fork" : "node", payload({ node: editor, ...(parents.length ? { parentIds: parents } : {}) })).then(ok => { if (ok) { setNodeId(editor.id); setEditor(null); } })}>{t("保存", "Save")}</Button></>}><Input label={t("标题", "Title")} value={editor.title} maxLength={200} onChange={title => setEditor({ ...editor, title })} /><Textarea label={editor.kind === "question" ? t("问题", "Question") : t("内容", "Content")} value={editor.body} maxLength={40000} onChange={event => setEditor({ ...editor, body: event.target.value })} />{editor.kind === "question" && <><Combobox label={t("角色", "Role")} value={editor.roleId} options={[{ value: "", label: t("继承画布角色", "Inherit canvas role") }, ...roles]} onValueChange={roleId => setEditor({ ...editor, roleId })} /><ModelPicker value={editor.selection} data={data} disabled={busy} change={selection => setEditor({ ...editor, selection })} t={t} /></>}<Notice text={error} /></Dialog>}
  </UiProvider>;
}

function ContextPreview({ preview, t }: { preview: CanvasPreview; t: Translate }) {
  return <section className="cv-context"><h3>{t("选定上下文", "Selected context")} <span>~{preview.estimatedTokens} tokens</span></h3>{preview.warnings.map((text, index) => <Notice key={index} text={text} />)}{preview.context.sources.map((source, index) => <details key={source.id}><summary><span>{index + 1}. {source.title}</span><small>{source.kind}</small></summary><pre>{source.text}</pre></details>)}{!preview.context.sources.length && <span className="cv-muted">{t("无上游内容", "No upstream context")}</span>}<details><summary>{t("当前请求", "Current request")}</summary><pre>{preview.prompt}</pre></details><span className="cv-audit">{preview.hash.slice(0, 16)}</span></section>;
}
function CanvasSurface() {
  const { snapshot } = usePluginSnapshot();
  return snapshot?.view.data && (snapshot.view.data as { nativeConversation?: boolean }).nativeConversation ? <NativeCanvas snapshot={snapshot} /> : <CanvasApp />;
}
mountPlugin(<ReactFlowProvider><CanvasSurface /></ReactFlowProvider>);
