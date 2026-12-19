import uiStylesCss from "@yomni/ui/host-styles.css";
import * as React from "react";
import * as ReactDOM from "react-dom";
import { createRoot } from "react-dom/client";
import * as uiFull from "@yomni/ui";
import * as uiMarkdown from "@yomni/ui/markdown";
import type {
  PluginSurfaceSnapshot,
  PluginSurfaceTheme,
} from "@yomni/contracts";

globalThis.__yomniTrustedRenderer = {
  react: React, uiStylesCss,
  reactDom: ReactDOM,
  uiFull,
  uiMarkdown,
  uiMarkdownCss: "",
};
const { createYomniFrontendModule } = await import("/workbench.js");
const { default: Workbench, __yomniModuleStyles } =
  createYomniFrontendModule(globalThis);
for (const css of __yomniModuleStyles) {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
}
const listeners = new Set<() => void>();
const themeListeners = new Set<(theme: PluginSurfaceTheme) => void>();
const stream = new EventSource("/changes");
stream.onmessage = () => listeners.forEach((listener) => listener());
const api = {
  ready: async () => {},
  snapshot: async (): Promise<PluginSurfaceSnapshot> =>
    (await fetch("/snapshot")).json(),
  action: async (id: string, value?: string) => {
    const response = await fetch("/action", {
      method: "POST",
      body: JSON.stringify({ id, value }),
    });
    if (!response.ok) throw new Error(await response.text());
    const next = await response.json();
    // Re-render the parent after the action receipt, like HostPanelRenderer's
    // theme/revision updates, while preserving the contribution's initial view.
    requestAnimationFrame(() => listeners.forEach((listener) => listener()));
    return next;
  },
  onChanged: (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  onThemeChanged: (listener: (theme: PluginSurfaceTheme) => void) => {
    themeListeners.add(listener);
    return () => themeListeners.delete(listener);
  },
  openConversation: async (sessionId: string) => {
    await fetch("/open", { method: "POST", body: sessionId });
  },
};
function App() {
  const [initial, setInitial] = React.useState<PluginSurfaceSnapshot>();
  const [current, setCurrent] = React.useState<PluginSurfaceSnapshot>();
  React.useEffect(() => {
    let alive = true;
    const refresh = () =>
      void api.snapshot().then((next) => {
        if (!alive) return;
        setInitial((previous) => previous ?? next);
        setCurrent(next);
        if (next.theme)
          themeListeners.forEach((listener) => listener(next.theme!));
      });
    const stop = api.onChanged(refresh);
    refresh();
    return () => {
      alive = false;
      stop();
    };
  }, []);
  return initial && current ? (
    <uiFull.UiProvider
      theme={current.theme?.mode ?? "light"}
      locale={current.locale.startsWith("zh") ? "zh-CN" : "en"}
      density="compact"
      className="fixture-host"
      style={{ height: "100%", width: "100%" }}
    >
      <Workbench
        api={api}
        snapshot={{ ...initial, locale: current.locale, theme: current.theme }}
        active
      />
    </uiFull.UiProvider>
  ) : null;
}
createRoot(document.getElementById("root")!).render(<App />);
