import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { PanelMenuRequest } from "@modera/contracts";
import { PanelMenuContent } from "./features/plugin-ui/PanelMenuContent";
import "@modera/ui/styles.css";
import "./panel-menu-entry.css";

type State = { id: number; request: PanelMenuRequest | null };
function Popup() {
  const [state, setState] = useState<State>({ id: 0, request: null });
  useEffect(() => {
    let alive = true;
    let received = false;
    const unsubscribe = window.modera.panelMenu.onChanged((next) => {
      received = true;
      if (alive) setState(next);
    });
    void window.modera.panelMenu.state().then((next) => {
      if (alive && !received) setState(next);
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);
  return state.request ? (
    <Content key={state.id} id={state.id} request={state.request} />
  ) : null;
}
function Content({ id, request }: { id: number; request: PanelMenuRequest }) {
  return (
    <PanelMenuContent
      request={request}
      choose={(action) => {
        void window.modera.panelMenu.choose(id, action);
      }}
      action={(action) => {
        void window.modera.panelMenu.action(id, action);
      }}
      fit={(height) => {
        void window.modera.panelMenu.fit(id, height);
      }}
    />
  );
}
const root = createRoot(document.getElementById("root")!);
root.render(<Popup />);
// This entry owns its root; dispose it before Vite evaluates the entry again.
if (import.meta.hot) import.meta.hot.dispose(() => root.unmount());
