import uiStylesCss from "@yomni/ui/host-styles.css";
import * as React from "react";
import { createRoot } from "react-dom/client";
import * as uiFull from "@yomni/ui";
import type { PluginSurfaceSnapshot } from "@yomni/contracts";

globalThis.__yomniTrustedRenderer = { react: React, uiStylesCss, uiFull };
const { createYomniFrontendModule } = await import("/workbench.js");
const { default: Workbench } = createYomniFrontendModule();
const listeners = new Set<() => void>();
const stream = new EventSource("/changes");
stream.onmessage = () => listeners.forEach((listener) => listener());
const api = {
  ready: async () => {},
  snapshot: async () => (await fetch("/snapshot")).json(),
  action: async (id: string, value?: string) => {
    const response = await fetch("/action", {
      method: "POST",
      body: JSON.stringify({ id, value }),
    });
    if (!response.ok) throw new Error(await response.text());
    const snapshot = await response.json();
    listeners.forEach((listener) => listener());
    return snapshot;
  },
  onChanged: (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  onThemeChanged: () => () => {},
  openConversation: async (sessionId: string) => {
    await fetch("/open", { method: "POST", body: sessionId });
  },
};
function App() {
  // The host owns its theme, but workbench props retain their initial snapshot.
  // Updates must still arrive through the plugin's bound subscription.
  const [snapshot, setSnapshot] = React.useState<PluginSurfaceSnapshot>();
  const [hostSnapshot, setHostSnapshot] =
    React.useState<PluginSurfaceSnapshot>();
  React.useEffect(() => {
    let alive = true;
    const refresh = () =>
      void api.snapshot().then((next) => {
        if (!alive) return;
        setSnapshot((initial) => initial ?? next);
        setHostSnapshot(next);
      });
    const unsubscribe = api.onChanged(refresh);
    refresh();
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);
  return snapshot && hostSnapshot ? (
    <uiFull.UiProvider
      theme={hostSnapshot.theme.mode}
      accent={hostSnapshot.theme.accent}
      locale={hostSnapshot.locale.startsWith("en") ? "en" : "zh-CN"}
      density="compact"
      className="fixture-host"
      style={
        {
          height: "100%",
          width: "100%",
          "--yomni-font": '"Segoe UI", "Yomni host fixture", sans-serif',
          "--yomni-content-font": '"Segoe UI", "Yomni host fixture", sans-serif',
          "--yomni-ui-size": "13px",
        } as React.CSSProperties
      }
    >
      <Workbench api={api} snapshot={snapshot} active />
    </uiFull.UiProvider>
  ) : null;
}
createRoot(document.getElementById("root")!).render(<App />);
