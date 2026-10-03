import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ReactFlow, ReactFlowProvider, Background, Controls, Handle, Position, applyNodeChanges, useReactFlow, useStore, type Node, type NodeProps } from "@xyflow/react";
import { frontend } from "@modera/plugin-sdk/react";
import { ChevronDown, ChevronRight, GitBranch, LoaderCircle, MessageSquare, Maximize2, Check } from "lucide-react";
import { UiProvider } from "@modera/ui";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { PluginSurfaceSnapshot } from "@modera/plugin-sdk";
import { type NativeTranscript, type NativeTurn } from "../src/native-turns";
import { projectMap, turnKey } from "../src/project-map";

type TurnNode = Node<{ turn: NativeTurn; zh: boolean; branch: boolean; collapsed: boolean; focus(): void; toggle(): void }, "turn">;
function TurnCard({ data, selected }: NodeProps<TurnNode>) {
  const flow = useReactFlow();
  const compact = useStore(state => state.transform[2] < 0.65);
  const folded = (data.collapsed || compact) && !data.turn.running;
  const status = data.turn.running ? (data.zh ? "执行中" : "Running") : data.turn.answer ? (data.zh ? "已回答" : "Answered") : (data.zh ? "暂无回答" : "No response");
  return <article className={`cv-turn${selected ? " selected" : ""}${folded ? " folded" : ""}${data.turn.running ? " running" : ""}`}>
    <Handle type="target" position={Position.Top} />
    <header className="cv-turn-meta">
      <button type="button" className="cv-icon nodrag" title={data.zh ? (folded ? "展开节点" : "折叠节点") : (folded ? "Expand node" : "Collapse node")} aria-label={data.zh ? "切换节点折叠" : "Toggle node collapse"} aria-expanded={!folded} onClick={event => { event.stopPropagation(); if (compact && folded) { const node = flow.getNode(turnKey(data.turn)); if (node) void flow.setCenter(node.position.x + 190, node.position.y + 120, { zoom: 1, duration: 180 }); if (data.collapsed) data.toggle(); } else data.toggle(); }}>{folded ? <ChevronRight size={15} /> : <ChevronDown size={15} />}</button>
      <span className="cv-turn-kind">{data.branch ? <GitBranch size={13} /> : <MessageSquare size={13} />}{data.zh ? (data.branch ? "分支" : "对话") : (data.branch ? "Branch" : "Conversation")}</span>
      <span className={`cv-turn-status${data.turn.running ? " active" : ""}`}>{data.turn.running ? <LoaderCircle size={12} className="cv-spin" /> : <Check size={12} />}{status}</span>
      <button type="button" className="cv-icon nodrag" title={data.zh ? "查看完整会话" : "Open conversation details"} aria-label={data.zh ? "查看完整会话" : "Open conversation details"} onClick={event => { event.stopPropagation(); data.focus(); }}><Maximize2 size={14} /></button>
    </header>
    <h3>{data.turn.question}</h3>
    {folded ? <p className="cv-turn-excerpt">{data.turn.answer.replace(/[#*`>]/g, "").slice(0, 260) || (data.zh ? "暂无回答" : "No response yet")}</p> : <div className="cv-turn-reading nodrag nopan nowheel">
      {data.turn.thinking && <details className="cv-turn-thinking"><summary>{data.zh ? "思考过程" : "Reasoning"}</summary><p>{data.turn.thinking.slice(0, 1600)}</p></details>}
      {data.turn.answer ? <div className="cv-turn-prose"><ReactMarkdown remarkPlugins={[remarkGfm]}>{data.turn.answer.slice(0, 5000)}</ReactMarkdown></div> : <p className="cv-turn-placeholder">{data.zh ? (data.turn.running ? "正在处理…" : "暂无回答") : (data.turn.running ? "Working…" : "No response yet")}</p>}
    </div>}
    <footer><span>{data.zh ? `${data.turn.messageIds.length} 条消息` : `${data.turn.messageIds.length} messages`}</span>{data.turn.truncated && <span>{data.zh ? "部分内容" : "Partial content"}</span>}</footer>
    <Handle type="source" position={Position.Bottom} />
  </article>;
}
const nodeTypes = { turn: TurnCard };
export function NativeCanvas({ snapshot }: { snapshot: PluginSurfaceSnapshot }) {
  return <ReactFlowProvider><NativeMap snapshot={snapshot} /></ReactFlowProvider>;
}
function NativeMap({ snapshot }: { snapshot: PluginSurfaceSnapshot }) {
  useEffect(() => { void frontend().ready().catch(() => {}); }, []);
  const transcript = (snapshot as PluginSurfaceSnapshot & { conversation?: NativeTranscript }).conversation;
  const data = snapshot.view.data as { positions?: { id: string; x: number; y: number }[]; collapsedNodeIds?: string[]; transcripts?: NativeTranscript[]; warnings?: string[] };
  const positions = data.positions ?? [];
  const graph = useMemo(() => projectMap(data.transcripts ?? [], transcript), [data.transcripts, transcript]);
  const [nodes, setNodes] = useState<TurnNode[]>([]);
  const [collapsed, setCollapsed] = useState<string[]>(data.collapsedNodeIds ?? []);
  const [error, setError] = useState("");
  const flow = useReactFlow();
  const zh = snapshot.locale.startsWith("zh");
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
    void frontend().action("collapsed", JSON.stringify(next)).catch(cause => setError(String(cause)));
  }, [turnIds]);
  const focus = (turn: NativeTurn) => void frontend().focusConversationMessage(turn.id, turn.sessionId).catch(cause => setError(String(cause)));
  const toggle = (id: string) => {
    const next = collapsed.includes(id) ? collapsed.filter(value => value !== id) : [...collapsed, id];
    setCollapsed(next);
    void frontend().action("collapsed", JSON.stringify(next)).catch(cause => setError(String(cause)));
  };
  useEffect(() => {
    setNodes(current => graph.turns.map(turn => {
      const id = turnKey(turn), saved = positions.find(position => position.id === id), existing = current.find(node => node.id === id);
      return { id, type: "turn", position: existing?.position ?? (saved ? { x: saved.x, y: saved.y } : graph.positions.get(id)!), data: { turn, zh, branch: graph.edges.some(edge => edge.target === id && edge.branch), collapsed: collapsed.includes(id), focus: () => focus(turn), toggle: () => toggle(id) }, ...(existing?.selected ? { selected: true } : {}) };
    }));
  }, [graph, zh, collapsed]);
  const nodeKey = nodes.map(node => node.id).join(":");
  useEffect(() => {
    if (!nodeKey) return;
    const timer = setTimeout(() => void flow.fitView({ padding: 0.2, maxZoom: 1, duration: 180 }), 100);
    return () => clearTimeout(timer);
  }, [nodeKey, flow]);
  const edges = graph.edges.map(edge => ({ ...edge, type: "smoothstep", style: { stroke: edge.branch ? "#b2832e" : "#5d7bb3", strokeWidth: 1.6 } }));
  const style = Object.fromEntries(Object.entries(snapshot.theme?.colors ?? {}).filter(([, value]) => value !== undefined).map(([key, value]) => [`--mu-${key}`, value])) as CSSProperties;
  return <UiProvider className="cv-scope" density="compact" theme={snapshot.theme?.mode ?? "light"} accent={snapshot.theme?.accent ?? "#3978f6"} locale={zh ? "zh-CN" : "en"} style={style}><div className="cv-native-map cv-flow">
    {error && <div role="alert" className="cv-error">{error}</div>}
    {data.warnings?.map(warning => <div role="status" className="cv-warning" key={warning}>{warning}</div>)}
    {!!transcript?.omittedMessages && <div role="status" className="cv-warning">{zh ? "部分历史未在画布展示，请查看原生会话。" : "Some history is not shown; consult the native conversation."}</div>}
    <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} nodesConnectable={false} onNodeClick={(_event, node) => focus(node.data.turn)} onNodesChange={changes => setNodes(current => applyNodeChanges(changes, current))} onNodeDragStop={(_event, node) => {
      const next = nodes.map(item => item.id === node.id ? node : item);
      void frontend().action("positions", JSON.stringify(next.map(item => ({ id: item.id, x: item.position.x, y: item.position.y })))).catch(cause => setError(String(cause)));
    }} fitView fitViewOptions={{ maxZoom: 1 }} minZoom={0.2} maxZoom={2} colorMode={snapshot.theme?.mode ?? "light"} deleteKeyCode={null}><Background gap={24} size={1} /><Controls showInteractive={false} /></ReactFlow>
  </div></UiProvider>;
}
