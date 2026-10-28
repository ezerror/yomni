import * as React from "react";
import { createRoot } from "react-dom/client";
import * as uiFull from "@anypal/ui";

globalThis.__palTrustedRenderer = { react: React, uiFull };
const { default: Workbench } = await import("/workbench.js");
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
  const [snapshot, setSnapshot] = React.useState();
  React.useEffect(() => {
    const refresh = () => void api.snapshot().then(setSnapshot);
    refresh();
  }, []);
  return snapshot ? <Workbench api={api} snapshot={snapshot} active /> : null;
}
createRoot(document.getElementById("root")!).render(<App />);
