import React, { useEffect, useState } from "react";
import type { PluginSurfaceSnapshot } from "@anypal/contracts";
import uiCss from "@anypal/ui/styles.css";
import WorkflowPanel from "./workflow-panel";

interface Props {
  api: {
    command: { execute<T>(id: string, input: unknown): Promise<T> };
    openConversation(sessionId: string): Promise<void>;
    snapshot(): Promise<PluginSurfaceSnapshot>;
    onChanged(listener: () => void): () => void;
  };
  snapshot: PluginSurfaceSnapshot;
}
export default function WorkflowPanelHost({ api, snapshot }: Props) {
  const [current, setCurrent] = useState(snapshot);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    let revision = 0;
    const refresh = async () => {
      const selected = ++revision;
      try {
        const value = await api.snapshot();
        if (alive && selected === revision) setCurrent(value);
      } catch {
        if (alive && selected === revision)
          setError("无法读取工作流，请重新打开面板。");
      }
    };
    const stop = api.onChanged(() => void refresh());
    return () => {
      alive = false;
      stop();
    };
  }, [api]);
  useEffect(() => {
    setCurrent(snapshot);
  }, [snapshot]);
  const act = async (action: string, value?: string) => {
    setBusy(true);
    setError("");
    try {
      await api.command.execute("pal.workflow.presentation.act", {
        action,
        value,
      });
      setCurrent(await api.snapshot());
      return true;
    } catch {
      setError("操作失败，请检查工作流内容和模型设置后重试。");
      return false;
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <style>{uiCss}</style>
      <WorkflowPanel
        data={current.view.data}
        busy={busy}
        error={error}
        act={act}
        openConversation={(sessionId) =>
          void api
            .openConversation(sessionId)
            .catch(() => setError("无法打开子会话，请从会话列表中查找。"))
        }
      />
    </>
  );
}
