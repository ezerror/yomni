import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background, BackgroundVariant, Handle, MarkerType, Position, ReactFlow,
  ReactFlowProvider, applyNodeChanges, useReactFlow,
  type Connection, type Edge, type Node, type NodeProps, type OnNodesChange,
} from "@xyflow/react";
import { Button, Input, ModelBrandIcon, Textarea } from "@anypal/ui";
import { MarkdownView } from "@anypal/ui/markdown";
import { Bot, ChevronDown, Clock3, EllipsisVertical, GitBranch, PanelRight, Plus, Search, SquareTerminal, Trash2, X } from "@anypal/ui/icons";
import { conditionCases, conditionElseId, topologicalOrder, type WorkflowGraph, type WorkflowNode } from "../src/graph";
import type { NodeState } from "../src/store";
import { ConditionSettings } from "./condition-settings";
import flowCss from "@xyflow/react/dist/style.css";
import css from "./workflow.css";
import markdownCss from "@anypal/ui/markdown.css";

type Props = {
  graph: WorkflowGraph;
  models?: readonly WorkflowModelOption[];
  selection?: { profileId: string; model: string };
  contextMode?: "handoff" | "none" | "shared";
  states?: Record<string, NodeState>;
  editable: boolean;
  generating?: boolean;
  viewportHeight?: number | string;
  onChange?(graph: WorkflowGraph): void;
  onOpenConversation?(sessionId: string): void;
  onOpenSidebar?(): void;
};
export type WorkflowModelOption = { profileId: string; name: string; models: readonly string[]; efforts?: Readonly<Record<string, readonly string[]>> };
const emptyModelOptions: readonly WorkflowModelOption[] = [];
type CardData = { item: WorkflowNode; state?: NodeState; order: number; editable: boolean; generating?: boolean; modelLabel: string; providerLabel: string; onConfigure(): void; onDelete(): void };
type CardNode = Node<CardData, "task">;
type NodeKind = "agent" | "script" | "condition";
const nodeCatalog: { kind: NodeKind; title: string; description: string; group: string }[] = [
  { kind: "agent", title: "Agent 任务", description: "调用模型完成开放任务", group: "智能节点" },
  { kind: "script", title: "脚本", description: "在项目目录运行命令", group: "操作节点" },
  { kind: "condition", title: "条件分支", description: "按结果选择后续路径", group: "逻辑节点" },
];
const KindIcon = ({ kind, size = 15 }: { kind: NodeKind; size?: number }) =>
  kind === "agent" ? <Bot size={size} aria-hidden="true" /> :
  kind === "script" ? <SquareTerminal size={size} aria-hidden="true" /> :
  <GitBranch size={size} aria-hidden="true" />;
const statusLabel: Record<string, string> = {
  pending: "待执行", scheduled: "等待中", running: "运行中",
  completed: "已完成", failed: "失败", cancelled: "已取消", skipped: "已跳过",
};
const edgeId = (source: string, target: string, when?: string) => `${source}::${when ?? ""}::${target}`;
const conditionOperatorLabel = { equals: "等于", notEquals: "不等于", contains: "包含", notContains: "不包含" };
const taskSummary = (item: WorkflowNode) =>
  item.kind === "script" ? `${item.script?.executable ?? "未配置程序"} ${item.script?.args.join(" ") ?? ""}` :
  item.kind === "condition" ? `${conditionCases(item.condition).length} 个条件 · 未命中时走 ELSE` :
  item.description.trim() || item.prompt.split("\n").map((line) => line.replace(/^\s*(?:[-*#]+|\d+[.)])\s*/, "").trim()).find(Boolean) || "点击查看任务内容";
const displayError = (node: WorkflowNode, message?: string) => {
  if (!message) return "";
  if (/^(脚本退出码|脚本输出|工作流没有绑定)/.test(message)) return message;
  return node.kind === "script"
    ? "脚本未能启动或运行。请检查程序、参数和项目工作目录后续跑。"
    : "任务未完成。请打开子会话检查后续跑。";
};

function TaskCard({ data, selected }: NodeProps<CardNode>) {
  const [menuOpen, setMenuOpen] = useState(false);
  const status = data.state?.status ?? "pending";
  const kind = data.item.kind ?? "agent";
  const catalog = nodeCatalog.find((entry) => entry.kind === kind)!;
  const tokens = data.state?.usage ? data.state.usage.inputTokens + data.state.usage.outputTokens : undefined;
  const duration = data.state?.startedAt && data.state.finishedAt
    ? Math.max(0, Math.round((Date.parse(data.state.finishedAt) - Date.parse(data.state.startedAt)) / 1000)) : undefined;
  return <div className={`pal-wf-node pal-wf-kind-${kind} pal-wf-${status}${selected ? " selected" : ""}`}>
    <Handle type="target" position={Position.Left} isConnectable={data.editable} />
    <span className="pal-wf-node-badge"><KindIcon kind={kind} size={12} />{kind === "agent" ? "LLM" : catalog.title}</span>
    <div className="pal-wf-node-heading"><span className="pal-wf-node-type">{kind === "agent" ? <ModelBrandIcon model={`${data.providerLabel} ${data.modelLabel}`} size={17} /> : <span className="pal-wf-node-symbol"><KindIcon kind={kind} /></span>}<strong>{kind === "agent" ? data.providerLabel : catalog.title}</strong></span><span className="pal-wf-node-head-actions"><span className="pal-wf-node-status">{data.generating ? "生成中" : statusLabel[status] ?? status}</span>{data.editable && <button type="button" className="pal-wf-node-menu-trigger nodrag" aria-label={`${data.item.label} 节点操作`} aria-expanded={menuOpen} onClick={(event) => { event.stopPropagation(); setMenuOpen((open) => !open); }}><EllipsisVertical size={14} /></button>}</span></div>
    {menuOpen && <div className="pal-wf-node-menu nodrag" role="menu"><button type="button" role="menuitem" onClick={(event) => { event.stopPropagation(); setMenuOpen(false); data.onConfigure(); }}>配置节点</button><button type="button" role="menuitem" onClick={(event) => { event.stopPropagation(); setMenuOpen(false); data.onDelete(); }}>删除节点</button></div>}
    {(kind !== "condition" || data.item.label !== "条件分支") && <div className="pal-wf-node-main"><strong>{data.item.label || "未命名任务"}</strong></div>}
    {data.item.description && <p className="pal-wf-node-description">{data.item.description}</p>}
    {kind !== "condition" && <div className={`pal-wf-node-preview${kind === "script" ? " pal-wf-node-command" : ""}`}><small>{kind === "script" ? "COMMAND" : "PROMPT"}</small><span>{kind === "agent" ? data.item.prompt || "尚未填写提示词" : taskSummary(data.item)}</span></div>}
    <div className="pal-wf-node-footer">{kind === "agent" && <span className="pal-wf-node-model"><ModelBrandIcon model={`${data.providerLabel} ${data.modelLabel}`} size={12} />{data.modelLabel}</span>}<span className="pal-wf-node-stats">{tokens !== undefined && <span>{data.state?.usage?.source === "estimate" ? "≈" : ""}{tokens.toLocaleString()} Tokens</span>}{duration !== undefined && <span><Clock3 size={11} />{duration} 秒</span>}</span></div>
    {kind === "condition" ? <div className="pal-wf-branches">
      {conditionCases(data.item.condition).map((entry, index) => <div key={entry.id} className="pal-wf-branch-row"><span className="pal-wf-branch-case">CASE {index + 1}<small>{entry.field === "exitCode" ? "退出码" : "输出"} {conditionOperatorLabel[entry.operator]} {entry.value || "待配置"}</small></span><span className="pal-wf-branch-name">{index === 0 ? "IF" : "ELIF"}</span><Handle id={entry.id} type="source" position={Position.Right} isConnectable={data.editable} /></div>)}
      <div className="pal-wf-branch-row pal-wf-branch-else"><span>未命中以上条件</span><span className="pal-wf-branch-name">ELSE</span><Handle id={conditionElseId(data.item.condition)} type="source" position={Position.Right} isConnectable={data.editable} /></div>
    </div> : <Handle type="source" position={Position.Right} isConnectable={data.editable} />}
  </div>;
}
const nodeTypes = { task: TaskCard };

function CanvasContent({ graph, models = emptyModelOptions, selection, contextMode, states, editable, generating, viewportHeight, onChange, onOpenConversation, onOpenSidebar }: Props) {
  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [catalogQuery, setCatalogQuery] = useState("");
  const [expandedGroups, setExpandedGroups] = useState<string[]>(["智能节点", "操作节点", "逻辑节点"]);
  const [nodes, setNodes] = useState<CardNode[]>([]);
  const editorRef = useRef<HTMLElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const { fitView, zoomIn, zoomOut, screenToFlowPosition } = useReactFlow();
  const graphNodes = useMemo<CardNode[]>(
    () => graph.nodes.map((item, index) => ({
      id: item.id, type: "task", position: item.position,
      data: {
        item, state: states?.[item.id], order: index + 1, editable, generating,
        modelLabel: (contextMode === "shared" ? selection?.model : item.model || selection?.model) || "继承会话模型",
        providerLabel: models.find((profile) => profile.profileId === (contextMode === "shared" ? selection?.profileId : item.profileId || selection?.profileId))?.name || "Agent",
        onConfigure: () => { setSelectedNode(item.id); setSelectedEdge(null); },
        onDelete: () => { onChange?.({ ...graph, nodes: graph.nodes.filter((entry) => entry.id !== item.id), edges: graph.edges.filter((edge) => edge.source !== item.id && edge.target !== item.id) }); setSelectedNode(null); },
      },
      draggable: editable, selected: selectedNode === item.id,
    })),
    [graph, models, selection?.model, selection?.profileId, contextMode, states, editable, generating, selectedNode, onChange],
  );
  useEffect(() => setNodes(graphNodes), [graphNodes]);
  useEffect(() => {
    if (selectedNode || selectedEdge) editorRef.current?.scrollIntoView({ block: "nearest" });
  }, [selectedNode, selectedEdge]);
  const edges = useMemo<Edge[]>(
    () => graph.edges.map((edge) => ({
      id: edgeId(edge.source, edge.target, edge.when), source: edge.source, target: edge.target,
      ...(edge.when ? { sourceHandle: edge.when } : {}),
      type: "default", label: edge.delayMs ? `${edge.delayMs / 1000} 秒` : undefined,
      selected: selectedEdge === edgeId(edge.source, edge.target, edge.when),
      markerEnd: { type: MarkerType.ArrowClosed },
    })),
    [graph.edges, selectedEdge],
  );
  const node = graph.nodes.find((item) => item.id === selectedNode);
  const selectedProfile = models.find((item) => item.profileId === (node?.profileId || selection?.profileId));
  const edge = graph.edges.find((item) => edgeId(item.source, item.target, item.when) === selectedEdge);
  useEffect(() => {
    if (viewportHeight !== "100%" || !viewportRef.current) return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => void fitView({ padding: 0.1, maxZoom: 1, duration: 180 }));
    });
    observer.observe(viewportRef.current);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [fitView, viewportHeight]);
  const updateNode = (id: string, patch: Partial<WorkflowNode>) => onChange?.({
    ...graph, nodes: graph.nodes.map((item) => item.id === id ? { ...item, ...patch } : item),
  });
  const switchNodeKind = (item: WorkflowNode, kind: "agent" | "script" | "condition") => {
    if (item.kind === kind || (!item.kind && kind === "agent")) return;
    const outgoing = graph.edges.filter((edge) => edge.source === item.id);
    if (kind === "condition" && (outgoing.length > 2 || graph.edges.filter((edge) => edge.target === item.id).length > 1)) {
      setMessage("判断节点需要一个前置节点，且最多有真、假两条分支。请先调整连线。");
      return;
    }
    onChange?.({
      ...graph,
      nodes: graph.nodes.map((node) => node.id !== item.id ? node : {
        ...node, kind, prompt: kind === "agent" ? node.prompt : "",
        script: kind === "script" ? { executable: "", args: [], timeoutMs: 300_000 } : undefined,
        condition: kind === "condition" ? { cases: [{ id: "case-1", field: "output", operator: "contains", value: "" }] } : undefined,
      }),
      edges: graph.edges.map((edge) => edge.source !== item.id ? edge : {
        ...edge, when: kind === "condition" ? (outgoing.indexOf(edge) === 0 ? "case-1" : "else") : undefined,
      }),
    });
    setMessage("");
  };
  const onNodesChange: OnNodesChange<CardNode> = useCallback(
    (changes) => setNodes((current) => applyNodeChanges(changes, current)), [],
  );
  const connect = (connection: Connection) => {
    if (!editable || !connection.source || !connection.target) return;
    try {
      if (graph.edges.length >= 100) { setMessage("最多可添加 100 条依赖。"); return; }
      if (!graph.nodes.some((item) => item.id === connection.source) || !graph.nodes.some((item) => item.id === connection.target) || connection.source === connection.target)
        throw new Error("invalid connection");
      if (graph.nodes.find((item) => item.id === connection.target)?.kind === "condition" && graph.edges.some((item) => item.target === connection.target)) {
        setMessage("判断节点只能连接一个前置节点。"); return;
      }
      const source = graph.nodes.find((item) => item.id === connection.source)!;
      const existingBranches = graph.edges.filter((item) => item.source === connection.source).map((item) => item.when);
      const available = source.kind === "condition" ? [...conditionCases(source.condition).map((item) => item.id), conditionElseId(source.condition)] : [];
      const requested = available.includes(connection.sourceHandle ?? "") ? connection.sourceHandle! : undefined;
      const when = source.kind === "condition" ? requested ?? available.find((item) => !existingBranches.includes(item)) : undefined;
      if (source.kind === "condition" && (!when || existingBranches.includes(when))) { setMessage("该条件出口已连接，请选择其他出口。"); return; }
      if (graph.edges.some((item) => item.source === connection.source && item.target === connection.target && item.when === when)) return;
      const next = { ...graph, edges: [...graph.edges, { source: connection.source, target: connection.target, delayMs: 0, ...(when ? { when } : {}) }] };
      topologicalOrder(next);
      onChange?.(next);
      setMessage("");
    } catch {
      setMessage("无法添加连线：请避免循环依赖或连接节点自身。");
    }
  };
  const addNode = (kind: NodeKind, position?: { x: number; y: number }) => {
    if (graph.nodes.length >= 30) { setMessage("最多可添加 30 个节点。"); return; }
    const id = `node-${Date.now().toString(36)}`;
    const x = Math.max(0, ...graph.nodes.map((item) => item.position.x)) + 350;
    onChange?.({ ...graph, nodes: [...graph.nodes, { id, label: kind === "script" ? "新脚本" : kind === "condition" ? "条件分支" : "新任务", kind, prompt: "", description: "", ...(kind === "script" ? { script: { executable: "", args: [], timeoutMs: 300_000 } } : {}), ...(kind === "condition" ? { condition: { cases: [{ id: "case-1", field: "output", operator: "contains", value: "" }] } } : {}), position: position ?? { x, y: 60 } }] });
    setSelectedNode(id);
    setSelectedEdge(null);
    setCatalogOpen(false);
  };
  return <div className="pal-wf" role="group" aria-label={graph.title || "工作流画布"}>
    <style>{flowCss + "\n" + markdownCss + "\n" + css}</style>
    <div className="pal-wf-body">
      <div ref={viewportRef} className="pal-wf-viewport" style={{ height: viewportHeight ?? (graph.nodes.length <= 2 ? 310 : graph.nodes.length <= 5 ? 390 : 480) }}
        onDragOver={(event) => { if (editable && event.dataTransfer.types.includes("application/pal-workflow-node")) event.preventDefault(); }}
        onDrop={(event) => { const kind = event.dataTransfer.getData("application/pal-workflow-node"); if (!editable || !nodeCatalog.some((entry) => entry.kind === kind)) return; event.preventDefault(); addNode(kind as NodeKind, screenToFlowPosition({ x: event.clientX, y: event.clientY })); }}>
        <ReactFlow
          nodes={nodes} edges={edges} nodeTypes={nodeTypes} onNodesChange={onNodesChange}
          onNodeDragStop={(_, moved) => updateNode(moved.id, { position: { x: Math.round(moved.position.x), y: Math.round(moved.position.y) } })}
          onNodeClick={(_: React.MouseEvent, clicked: CardNode) => {
            setSelectedNode(clicked.id); setSelectedEdge(null);
          }}
          onEdgeClick={(_: React.MouseEvent, clicked: Edge) => { setSelectedEdge(clicked.id); setSelectedNode(null); }}
          onPaneClick={() => { setSelectedNode(null); setSelectedEdge(null); }}
          onConnect={connect} nodesConnectable={editable} nodesDraggable={editable}
          elementsSelectable fitView fitViewOptions={{ padding: 0.12, maxZoom: 1.15 }}
          minZoom={0.25} maxZoom={1.8} proOptions={{ hideAttribution: true }}
        ><Background variant={BackgroundVariant.Dots} gap={20} size={1} /></ReactFlow>
        {(editable || onOpenSidebar) && <div className="pal-wf-canvas-actions">
          {editable && <Button size="icon" variant={catalogOpen ? "secondary" : "quiet"} title="添加节点" aria-label="添加节点" aria-expanded={catalogOpen} onClick={() => setCatalogOpen((open) => !open)}><Plus size={18} aria-hidden="true" /></Button>}
          {onOpenSidebar && <Button size="icon" variant="quiet" title="在右侧打开工作流" aria-label="在右侧打开工作流" onClick={onOpenSidebar}><PanelRight size={16} aria-hidden="true" /></Button>}
        </div>}
        {editable && catalogOpen && <div className="pal-wf-catalog" role="dialog" aria-label="节点库">
          <div className="pal-wf-catalog-heading"><div><strong>添加节点</strong></div><Button size="icon" variant="quiet" aria-label="关闭节点库" onClick={() => setCatalogOpen(false)}><X size={15} /></Button></div>
          <Input label="搜索节点" hideLabel placeholder="搜索节点..." leftIcon={<Search size={14} />} value={catalogQuery} onChange={setCatalogQuery} />
          <div className="pal-wf-catalog-list">
            {!catalogQuery.trim() && <section className="pal-wf-catalog-recommended"><span>推荐</span><div>{nodeCatalog.filter((entry) => entry.kind !== "script").map((entry) => <button key={entry.kind} type="button" draggable onDragStart={(event) => event.dataTransfer.setData("application/pal-workflow-node", entry.kind)} onClick={() => addNode(entry.kind)}><span className={`pal-wf-catalog-symbol pal-wf-kind-${entry.kind}`}><KindIcon kind={entry.kind} size={14} /></span>{entry.title}</button>)}</div></section>}
            {[...new Set(nodeCatalog.map((entry) => entry.group))].map((group) => {
              const entries = nodeCatalog.filter((entry) => entry.group === group && `${entry.title} ${entry.description} ${entry.kind}`.toLowerCase().includes(catalogQuery.trim().toLowerCase()));
              if (!entries.length) return null;
              const expanded = catalogQuery.trim() !== "" || expandedGroups.includes(group);
              return <section key={group}><button type="button" className="pal-wf-catalog-group" aria-expanded={expanded} onClick={() => setExpandedGroups((current) => current.includes(group) ? current.filter((item) => item !== group) : [...current, group])}>{group}<ChevronDown size={13} aria-hidden="true" /></button>
                {expanded && entries.map((entry) => <button key={entry.kind} type="button" className={`pal-wf-catalog-item pal-wf-kind-${entry.kind}`} draggable
                  onDragStart={(event) => event.dataTransfer.setData("application/pal-workflow-node", entry.kind)} onClick={() => addNode(entry.kind)}>
                  <span className="pal-wf-catalog-symbol"><KindIcon kind={entry.kind} size={16} /></span><span><strong>{entry.title}</strong><small>{entry.description}</small></span><Plus size={14} className="pal-wf-catalog-add" aria-hidden="true" />
                </button>)}
              </section>;
            })}
          </div>
          {!nodeCatalog.some((entry) => `${entry.title} ${entry.description} ${entry.kind}`.toLowerCase().includes(catalogQuery.trim().toLowerCase())) && <p role="status">没有匹配的节点</p>}
        </div>}
        <div className="pal-wf-canvas-controls" aria-label="画布视图控制">
          <Button size="icon" variant="quiet" title="放大画布" aria-label="放大画布" onClick={() => void zoomIn({ duration: 180 })}>+</Button>
          <Button size="icon" variant="quiet" title="缩小画布" aria-label="缩小画布" onClick={() => void zoomOut({ duration: 180 })}>−</Button>
          <Button size="icon" variant="quiet" title="适应画布" aria-label="适应画布" onClick={() => void fitView({ padding: 0.12, maxZoom: 1.15, duration: 250 })}>⛶</Button>
        </div>
        {message && <div className="pal-wf-canvas-message" role="status">{message}</div>}
      </div>
      {(node || edge) && <aside ref={editorRef} className="pal-wf-editor">
        <div className="pal-wf-editor-heading">
          <div className="pal-wf-editor-title">{node && <span className={`pal-wf-editor-kind-icon pal-wf-kind-${node.kind ?? "agent"}`}><KindIcon kind={node.kind ?? "agent"} size={18} /></span>}<div><span>{node ? `${node.kind === "script" ? "脚本" : node.kind === "condition" ? "判断" : "Agent 任务"} · 节点 ${String(graph.nodes.indexOf(node) + 1).padStart(2, "0")}` : "依赖连线"}</span><strong>{node?.label ?? (edge ? `${graph.nodes.find((item) => item.id === edge.source)?.label} → ${graph.nodes.find((item) => item.id === edge.target)?.label}` : "")}</strong></div></div>
          <Button size="icon" variant="quiet" aria-label="关闭详情" onClick={() => { setSelectedNode(null); setSelectedEdge(null); }}><X size={16} /></Button>
        </div>
        <div className="pal-wf-editor-content">{node && (editable ? <>
          {node.kind !== "condition" && <>
          <div className="pal-wf-editor-section-heading"><strong>基本设置</strong></div>
          <Input label="任务标题" value={node.label} onChange={(label) => updateNode(node.id, { label })} />
          <div className="pal-wf-kind-select" role="group" aria-label="节点类型"><Button size="small" variant={node.kind === "agent" || !node.kind ? "secondary" : "quiet"} aria-pressed={node.kind === "agent" || !node.kind} onClick={() => switchNodeKind(node, "agent")}><Bot size={14} />Agent</Button><Button size="small" variant={node.kind === "script" ? "secondary" : "quiet"} aria-pressed={node.kind === "script"} onClick={() => switchNodeKind(node, "script")}><SquareTerminal size={14} />脚本</Button><Button size="small" variant="quiet" aria-pressed={false} onClick={() => switchNodeKind(node, "condition")}><GitBranch size={14} />判断</Button></div>
          <div className="pal-wf-editor-section-heading pal-wf-editor-section-divider"><strong>{node.kind === "script" ? "运行命令" : "模型与提示词"}</strong></div>
          </>}
          {node.kind !== "script" && node.kind !== "condition" && <>
            <label className="pal-wf-editor-select">Provider
              <span className="pal-wf-select-shell"><ModelBrandIcon model={selectedProfile?.name || selection?.model || "Agent"} size={16} /><select value={node.profileId ?? ""} disabled={models.length === 0 || contextMode === "shared"} onChange={(event) => { const profileId = event.target.value; updateNode(node.id, { profileId: profileId || undefined, model: profileId ? models.find((item) => item.profileId === profileId)?.models[0] : undefined, reasoningEffort: undefined }); }}>
                <option value="">继承会话配置{selection?.profileId && selectedProfile && !node.profileId ? ` · ${selectedProfile.name}` : ""}</option>
                {models.map((item) => <option key={item.profileId} value={item.profileId}>{item.name}</option>)}
                {node.profileId && !models.some((item) => item.profileId === node.profileId) && <option value={node.profileId}>原配置不可用</option>}
              </select></span>
            </label>
            <label className="pal-wf-editor-select">Model
              <span className="pal-wf-select-shell"><ModelBrandIcon model={node.model || selection?.model || "Agent"} size={16} /><select value={node.model ?? ""} disabled={!selectedProfile || contextMode === "shared"} onChange={(event) => updateNode(node.id, { model: event.target.value || undefined, reasoningEffort: undefined })}>
                <option value="">继承会话模型{selection?.model ? ` · ${selection.model}` : ""}</option>
                {selectedProfile?.models.map((item) => <option key={item} value={item}>{item}</option>)}
                {node.model && !selectedProfile?.models.includes(node.model) && <option value={node.model}>原模型不可用 · {node.model}</option>}
              </select></span>
            </label>
            {contextMode === "shared" && <p className="pal-wf-editor-hint">共享会话中的所有节点使用工作流的会话模型。</p>}
          </>}
          {node.kind === "script" ? <div className="pal-wf-script-settings">
            <div className="pal-wf-script-command-row"><Input label="程序" value={node.script?.executable ?? ""} onChange={(executable) => updateNode(node.id, { script: { executable, args: node.script?.args ?? [], timeoutMs: node.script?.timeoutMs ?? 300_000, continueOnNonZero: node.script?.continueOnNonZero } })} /><Input label="超时 · 秒" type="number" min="1" max="1800" value={String((node.script?.timeoutMs ?? 300_000) / 1000)} onChange={(seconds) => updateNode(node.id, { script: { executable: node.script?.executable ?? "", args: node.script?.args ?? [], timeoutMs: Math.max(1000, Math.min(1_800_000, Math.round(Number(seconds) * 1000) || 1000)), continueOnNonZero: node.script?.continueOnNonZero } })} /></div>
            <Textarea label="参数" value={node.script?.args.join("\n") ?? ""} onChange={(event) => updateNode(node.id, { script: { executable: node.script?.executable ?? "", args: event.target.value ? event.target.value.split("\n") : [], timeoutMs: node.script?.timeoutMs ?? 300_000, continueOnNonZero: node.script?.continueOnNonZero } })} rows={5} />
            <p className="pal-wf-editor-hint">每行一个参数，直接传给程序；在项目目录运行。</p>
            <label className="pal-wf-script-option"><span><strong>允许非零退出码</strong><small>继续到判断节点，由它检查退出码</small></span><input type="checkbox" checked={node.script?.continueOnNonZero === true} onChange={(event) => updateNode(node.id, { script: { executable: node.script?.executable ?? "", args: node.script?.args ?? [], timeoutMs: node.script?.timeoutMs ?? 300_000, continueOnNonZero: event.target.checked } })} /></label>
          </div> : node.kind === "condition" ? <ConditionSettings node={node} graph={graph} state={states?.[node.id]} onChange={onChange ?? (() => {})} onMessage={setMessage} /> : <><Textarea label="Prompt" value={node.prompt} onChange={(event) => updateNode(node.id, { prompt: event.target.value })} rows={7} /><Textarea label="Instructions" value={node.instructions ?? ""} onChange={(event) => updateNode(node.id, { instructions: event.target.value || undefined })} rows={4} /></>}
          {node.kind !== "condition" && <Input label="节点说明" value={node.description} onChange={(description) => updateNode(node.id, { description })} />}
          <Button size="small" variant="quiet" className="pal-wf-danger" onClick={() => {
            onChange?.({ ...graph, nodes: graph.nodes.filter((item) => item.id !== node.id), edges: graph.edges.filter((item) => item.source !== node.id && item.target !== node.id) });
            setSelectedNode(null);
          }}><Trash2 size={14} />删除节点</Button>
        </> : <>
          <span className={`pal-wf-state-line pal-wf-state-${states?.[node.id]?.status ?? "pending"}`}>{generating ? "生成中 · 尚未提交" : statusLabel[states?.[node.id]?.status ?? "pending"] ?? states?.[node.id]?.status}</span>
          {node.description && <p className="pal-wf-editor-description">{node.description}</p>}
          {node.kind === "script" && <section className="pal-wf-editor-section"><h3>执行命令</h3><code>{node.script?.executable} {node.script?.args.join(" ")}</code><small>超时 {Math.round((node.script?.timeoutMs ?? 300_000) / 1000)} 秒{states?.[node.id]?.exitCode !== undefined ? ` · 退出码 ${states[node.id]!.exitCode ?? "无"}` : ""}</small></section>}
          {node.kind === "condition" && <section className="pal-wf-editor-section"><h3>条件分支</h3>{conditionCases(node.condition).map((item, index) => <code key={item.id}>{index === 0 ? "IF" : "ELIF"} · {item.field === "exitCode" ? "退出码" : "输出"} {conditionOperatorLabel[item.operator]} {item.value}</code>)}<small>ELSE · 以上条件均未命中</small>{states?.[node.id]?.branchId && <small>命中：{states[node.id]!.branchId}</small>}</section>}
          {states?.[node.id]?.error && <p className="pal-wf-editor-error" role="alert">{displayError(node, states[node.id]!.error)}</p>}
          {states?.[node.id]?.handoff && node.kind !== "condition" && <section className="pal-wf-editor-section"><h3>{node.kind === "script" ? "运行结果" : "交接内容"}</h3>{node.kind === "script" ? <pre>{states[node.id]!.handoff}</pre> : <div className="pal-wf-editor-markdown"><MarkdownView>{states[node.id]!.handoff!}</MarkdownView></div>}</section>}
        </>)}
        {edge && (editable ? <>
          {graph.nodes.find((item) => item.id === edge.source)?.kind === "condition" && <label className="pal-wf-editor-select">分支<select value={edge.when ?? ""} onChange={(event) => {
            const when = event.target.value;
            if (graph.edges.some((item) => item !== edge && item.source === edge.source && item.when === when)) { setMessage("该判断节点已有同名分支。"); return; }
            onChange?.({ ...graph, edges: graph.edges.map((item) => item === edge ? { ...item, when } : item) });
            setMessage("");
          }}>{conditionCases(graph.nodes.find((item) => item.id === edge.source)?.condition).map((item, index) => <option key={item.id} value={item.id}>{index === 0 ? "IF" : `ELIF ${index}`}</option>)}<option value={conditionElseId(graph.nodes.find((item) => item.id === edge.source)?.condition)}>ELSE</option></select></label>}
          <Input label="延时（秒）" type="number" min="0" value={String(edge.delayMs / 1000)} onChange={(value) => onChange?.({ ...graph, edges: graph.edges.map((item) => item === edge ? { ...item, delayMs: Math.max(0, Math.round(Number(value) * 1000) || 0) } : item) })} />
          <Button size="small" variant="quiet" className="pal-wf-danger" onClick={() => { onChange?.({ ...graph, edges: graph.edges.filter((item) => item !== edge) }); setSelectedEdge(null); }}>删除连线</Button>
        </> : <span className="pal-wf-state-line">{edge.when ? `${edge.when === "false" || edge.when === "else" ? "ELSE" : edge.when === "true" ? "IF" : edge.when} 分支` : "前置任务完成后执行"}{edge.delayMs ? ` · 延时 ${edge.delayMs / 1000} 秒` : ""}</span>)}
        </div>
        {node && !editable && states?.[node.id]?.sessionId && onOpenConversation && <div className="pal-wf-editor-footer"><Button size="small" variant="secondary" onClick={() => onOpenConversation(states[node.id]!.sessionId!)}>打开子会话</Button></div>}
      </aside>}
    </div>
    {editable && <div className="pal-wf-canvas-caption">拖动节点调整布局，从右侧出口连接后续任务。</div>}
  </div>;
}

export function WorkflowCanvas(props: Props) {
  return <ReactFlowProvider><CanvasContent {...props} /></ReactFlowProvider>;
}
