import uiStylesCss from "@yomni/ui/host-styles.css";
import * as React from "react";
import { createRoot } from "react-dom/client";
import * as uiFull from "@yomni/ui";
import type { PluginSurfaceSnapshot } from "@yomni/contracts";
// @ts-expect-error The desktop injects the same trusted renderer singleton.
globalThis.__yomniTrustedRenderer = { react: React, uiStylesCss, uiFull };
// @ts-expect-error Served by the fixture host.
const { createYomniFrontendModule } = await import("/workbench.js");
const { default: Workbench } = createYomniFrontendModule();
const listeners = new Set<() => void>();
new EventSource("/changes").onmessage = () =>
  listeners.forEach((listener) => listener());
const api = {
  ready: async () => {},
  snapshot: async () => (await fetch("/snapshot")).json(),
  action: async (id: string, value?: string) => {
    const response = await fetch("/action", {
      method: "POST",
      body: JSON.stringify({ id, value }),
    });
    if (!response.ok) throw new Error(await response.text());
    const next = await response.json();
    listeners.forEach((listener) => listener());
    return next;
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
  const [snapshot, setSnapshot] = React.useState<PluginSurfaceSnapshot>();
  React.useEffect(() => {
    const refresh = () => {
      void api.snapshot().then(setSnapshot);
    };
    const off = api.onChanged(refresh);
    refresh();
    return off;
  }, []);
  return snapshot ? (
    <uiFull.UiProvider
      theme={snapshot.theme?.mode}
      accent={snapshot.theme?.accent}
      density="compact"
      locale={snapshot.locale.startsWith("zh") ? "zh-CN" : "en"}
      className="fixture-host"
      style={
        {
          height: "100%",
          "--yomni-font": '"Segoe UI", sans-serif',
        } as React.CSSProperties
      }
    >
      <Workbench api={api} snapshot={snapshot} active />
    </uiFull.UiProvider>
  ) : null;
}
createRoot(document.getElementById("root")!).render(<App />);
