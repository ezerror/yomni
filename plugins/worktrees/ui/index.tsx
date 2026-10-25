import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { pal } from "@anypal/plugin-sdk";
import type { PluginSurfaceSnapshot } from "@anypal/contracts";
import type { PanelData } from "../src/index";
import { WorktreesPanel } from "./panel";
import "@anypal/ui/styles.css";
import "./style.css";

function App() {
  const [snapshot, setSnapshot] = useState<PluginSurfaceSnapshot>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const openedSession = useRef<string | undefined>(undefined);
  useEffect(() => {
    const sessionId = (snapshot?.view.data as PanelData | undefined)?.openSessionId;
    if (!sessionId || openedSession.current === sessionId) return;
    openedSession.current = sessionId;
    void pal.openConversation(sessionId).catch(() => setError("新对话已创建，请从会话列表打开。"));
  }, [snapshot]);
  useEffect(() => {
    let alive = true, pending = false, again = false, running = false;
    const refresh = async () => {
      if (pending) { again = true; return; } pending = true;
      try { do { again = false; const next = await pal.snapshot(); running = (next.view.data as PanelData)?.job?.state === "running"; if (alive) { setSnapshot(next); setError(""); } } while (alive && again); }
      catch { if (alive) setError("无法刷新工作树，请检查项目和插件授权后重试。"); }
      finally { pending = false; }
    };
    const stop = pal.onChanged(() => void refresh());
    const theme = pal.onThemeChanged(value => setSnapshot(current => current ? { ...current, theme: value } : current));
    const timer = setInterval(() => { if (running) void refresh(); }, 2000);
    void pal.ready().then(refresh).catch(() => setError("无法连接插件，请重新打开面板。"));
    return () => { alive = false; stop(); theme(); clearInterval(timer); };
  }, []);
  const act = async (id: string, value?: string) => {
    if (busy) return false; setBusy(true);
    try { setSnapshot(await pal.action(id, value)); setError(""); return true; }
    catch { setError("操作未完成，请按提示检查后重试。"); return false; }
    finally { setBusy(false); }
  };
  return <>{error && <p role="alert" className="connection-error">{error}</p>}{snapshot ? <WorktreesPanel snapshot={snapshot} act={act} busy={busy} /> : <p className="connection-error">正在加载工作树…</p>}</>;
}
if (document.getElementById("root")) createRoot(document.getElementById("root")!).render(<App />);
