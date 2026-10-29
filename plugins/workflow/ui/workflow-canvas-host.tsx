import React, { useEffect, useState } from "react";
import type { PluginSurfaceSnapshot } from "@anypal/contracts";
import uiCss from "@anypal/ui/styles.css";
import type { FlowRecord } from "../src/store";
import { normalizeGraph, type WorkflowGraph } from "../src/graph";
import { WorkflowCanvas, type WorkflowModelOption } from "./canvas";
import { Button } from "@anypal/ui";

interface Props {
  api: {
    command: { execute<T>(id: string, input: unknown): Promise<T> };
    snapshot(): Promise<PluginSurfaceSnapshot>;
    onChanged(listener: () => void): () => void;
    openConversation(sessionId: string): Promise<void>;
  };
  snapshot: PluginSurfaceSnapshot;
}

export default function WorkflowCanvasHost({ api, snapshot }: Props) {
  const [current, setCurrent] = useState(snapshot);
  const [error, setError] = useState("");
  const [graph, setGraph] = useState<WorkflowGraph>();
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => setCurrent(snapshot), [snapshot]);
  useEffect(() => {
    let alive = true;
    let revision = 0;
    const refresh = async () => {
      const selected = ++revision;
      try {
        const value = await api.snapshot();
        if (alive && selected === revision) {
          setCurrent(value);
          setError("");
        }
      } catch {
        if (alive && selected === revision)
          setError("无法读取工作流，请从原会话重新打开画布。");
      }
    };
    const stop = api.onChanged(() => void refresh());
    return () => {
      alive = false;
      stop();
    };
  }, [api]);
  const { flow, canEdit, models } = (current.view.data as { flow?: FlowRecord; canEdit?: boolean; models?: WorkflowModelOption[] } | undefined) ?? {};
  useEffect(() => {
    if (!dirty || !canEdit) {
      setGraph(flow?.graph);
      if (!canEdit) setDirty(false);
    }
  }, [flow?.id, flow?.updatedAt, dirty, canEdit]);
  const save = async () => {
    if (!flow || !graph || !canEdit || busy) return;
    setBusy(true);
    setError("");
    try {
      normalizeGraph(graph);
      await api.command.execute("pal.workflow.presentation.act", {
        action: "updateGraph",
        value: JSON.stringify({ flowId: flow.id, graph }),
      });
      setDirty(false);
      setCurrent(await api.snapshot());
    } catch (cause) {
      setError(cause instanceof Error && /节点|连线|依赖|脚本|判断/.test(cause.message)
        ? cause.message : "保存失败。请检查节点、连线和参数后重试。");
    } finally {
      setBusy(false);
    }
  };
  return <>
    <style>{uiCss}</style>
    <div className="pal-wf-side-panel">
      {error && <p role="alert">{error}</p>}
      {flow && graph ? <WorkflowCanvas
        graph={graph}
        models={models}
        selection={flow.selection}
        contextMode={flow.contextMode}
        states={flow.nodes}
        editable={canEdit === true}
        onChange={(next) => { setGraph(next); setDirty(true); setError(""); }}
        viewportHeight="100%"
        onOpenConversation={(sessionId) => void api.openConversation(sessionId)}
      /> : <p role="status">工作流画布不可用，请从原会话重新打开。</p>}
      {canEdit && <div className="pal-wf-side-toolbar">
        <span>{dirty ? "有未保存的修改" : "草稿已保存"}</span>
        <Button size="small" variant="primary" disabled={!dirty || busy} onClick={() => void save()}>{busy ? "保存中…" : "保存画布"}</Button>
      </div>}
    </div>
  </>;
}
