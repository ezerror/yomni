import { useEffect, useState } from "react";
import { frontend, mountPlugin } from "@modera/plugin-sdk/react";
import type { PluginSurfaceSnapshot } from "@modera/plugin-sdk";
import { NativeCanvas } from "./native";
import "@xyflow/react/dist/style.css";
import "@modera/ui/styles.css";
import "./style.css";

function CanvasSurface() {
  const [snapshot, setSnapshot] = useState<PluginSurfaceSnapshot>();
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true, busy = false, pending = false;
    const refresh = async () => {
      if (busy) { pending = true; return; }
      busy = true;
      try {
        const next = await frontend().snapshot();
        if (alive) { setSnapshot(next); setError(""); }
      } catch (cause) { if (alive) setError(String(cause)); }
      finally { busy = false; if (pending && alive) { pending = false; void refresh(); } }
    };
    const unsubscribe = frontend().onChanged(() => void refresh());
    const theme = frontend().onThemeChanged(value => setSnapshot(current => current ? { ...current, theme: value } : current));
    const timer = setInterval(() => void refresh(), 1000);
    void refresh();
    return () => { alive = false; clearInterval(timer); unsubscribe(); theme(); };
  }, []);
  if (!snapshot) return <div role={error ? "alert" : "status"}>{error || "Loading canvas..."}</div>;
  return <>{error && <div role="alert" className="cv-error">{error}</div>}<NativeCanvas snapshot={snapshot} /></>;
}
mountPlugin(<CanvasSurface />);
