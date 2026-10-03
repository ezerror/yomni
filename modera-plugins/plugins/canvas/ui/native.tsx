import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { ReactFlow, ReactFlowProvider, Background, Controls, Handle, Position, applyNodeChanges, useReactFlow, type Node, type NodeProps } from "@xyflow/react";
import { frontend } from "@modera/plugin-sdk/react";
import { LoaderCircle, MessageCircle } from "lucide-react";
import { Button, UiProvider } from "@modera/ui";
import type { PluginSurfaceSnapshot } from "@modera/plugin-sdk";
import { nativeTurns, type NativeTranscript, type NativeTurn } from "../src/native-turns";

type TurnNode = Node<{ turn: NativeTurn; zh: boolean; focus(): void }, "turn">;
function TurnCard({ data, selected }: NodeProps<TurnNode>) {
  return <article className={`cv-node${selected ? " selected" : ""}`}>
    <Handle type="target" position={Position.Top} />
    <header><MessageCircle size={15} /><strong>{data.turn.question.slice(0, 160)}</strong>{data.turn.running && <LoaderCircle size={14} className="cv-spin" />}</header>
    <div className="cv-node-content">{data.turn.answer.slice(0, 1000)}</div>
    <footer><Button className="nodrag" variant="quiet" onClick={data.focus}><MessageCircle size={14} />{data.zh ? "查看会话" : "View conversation"}</Button>{data.turn.truncated && <span>{data.zh ? "展示已截断" : "Truncated display"}</span>}</footer>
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
  const positions = (snapshot.view.data as { positions?: { id: string; x: number; y: number }[] }).positions ?? [];
  const turns = useMemo(() => transcript ? nativeTurns(transcript) : [], [transcript]);
  const [nodes, setNodes] = useState<TurnNode[]>([]);
  const [error, setError] = useState("");
  const flow = useReactFlow();
  const zh = snapshot.locale.startsWith("zh");
  const focus = (id: string) => void frontend().focusConversationMessage(id).catch(cause => setError(String(cause)));
  useEffect(() => {
    setNodes(current => turns.map((turn, index) => {
      const saved = positions.find(position => position.id === turn.id);
      const existing = current.find(node => node.id === turn.id);
      return { id: turn.id, type: "turn", position: existing?.position ?? (saved ? { x: saved.x, y: saved.y } : { x: 100, y: index * 340 }), data: { turn, zh, focus: () => focus(turn.id) }, ...(existing?.selected ? { selected: true } : {}) };
    }));
  }, [turns, transcript?.sessionId, zh]);
  const nodeKey = nodes.map(node => node.id).join(":");
  useEffect(() => {
    if (!nodeKey) return;
    const timer = setTimeout(() => void flow.fitView({ padding: 0.18, maxZoom: 1, duration: 180 }), 100);
    return () => clearTimeout(timer);
  }, [nodeKey, flow]);
  const edges = turns.slice(1).map((turn, index) => ({ id: `${turns[index]!.id}:${turn.id}`, source: turns[index]!.id, target: turn.id }));
  const style = Object.fromEntries(Object.entries(snapshot.theme?.colors ?? {}).filter(([, value]) => value !== undefined).map(([key, value]) => [`--mu-${key}`, value])) as CSSProperties;
  return <UiProvider className="cv-scope" density="compact" theme={snapshot.theme?.mode ?? "light"} accent={snapshot.theme?.accent ?? "#3978f6"} locale={zh ? "zh-CN" : "en"} style={style}><div className="cv-native-map cv-flow">
    {error && <div role="alert" className="cv-error">{error}</div>}
    {!!transcript?.omittedMessages && <div role="status" className="cv-warning">{zh ? "部分历史未在画布展示，请查看原生会话。" : "Some history is not shown; consult the native conversation."}</div>}
    <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} nodesConnectable={false} onNodeClick={(_event, node) => focus(node.id)} onNodesChange={changes => setNodes(current => applyNodeChanges(changes, current))} onNodeDragStop={(_event, node) => {
      const next = nodes.map(item => item.id === node.id ? node : item);
      void frontend().action("positions", JSON.stringify(next.map(item => ({ id: item.id, x: item.position.x, y: item.position.y })))).catch(cause => setError(String(cause)));
    }} fitView fitViewOptions={{ maxZoom: 1 }} minZoom={0.15} maxZoom={2} colorMode={snapshot.theme?.mode ?? "light"} deleteKeyCode={null}><Background /><Controls showInteractive={false} /></ReactFlow>
    {!turns.length && <div className="cv-native-empty"><MessageCircle size={32} /><span>{zh ? "开始对话" : "Start a conversation"}</span></div>}
  </div></UiProvider>;
}
