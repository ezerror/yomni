import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { createRoot } from "react-dom/client";
import { UiProvider } from "@modera/ui/provider";
import { MenuSurface, MenuPanel, MenuAction } from "@modera/ui/menu";
import {
  X,
  PanelBottom,
  PanelRight,
  Columns2,
  Rows2,
  Globe,
  File,
  Terminal,
  Box,
} from "@modera/ui/icons";
import type { PanelMenuRequest } from "@modera/contracts";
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
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!ref.current) return;
    window.scrollTo(0, 0);
    let previousHeight = 0;
    const fit = () => {
      const height =
        Math.ceil(ref.current?.getBoundingClientRect().height ?? 0) + 16;
      if (height <= 16 || height === previousHeight) return;
      previousHeight = height;
      void window.modera.panelMenu.fit(id, height);
    };
    fit();
    ref.current.parentElement?.focus({ preventScroll: true });
    const observer = new ResizeObserver(fit);
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [id]);
  const choose = (action: string | null) =>
    void window.modera.panelMenu.choose(id, action);
  return (
    <UiProvider style={request.tokens as CSSProperties}>
      <div
        className="menu-window"
        tabIndex={-1}
        style={{ outline: "none" }}
        onContextMenu={(event) => event.preventDefault()}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            choose(null);
          }
          if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key))
            return;
          event.preventDefault();
          const items = Array.from(
            ref.current?.querySelectorAll<HTMLButtonElement>(
              "button:not(:disabled)",
            ) ?? [],
          );
          const current = items.indexOf(
            document.activeElement as HTMLButtonElement,
          );
          const index =
            event.key === "Home"
              ? 0
              : event.key === "End"
                ? items.length - 1
                : current < 0
                  ? event.key === "ArrowDown"
                    ? 0
                    : items.length - 1
                  : (current +
                      (event.key === "ArrowDown" ? 1 : -1) +
                      items.length) %
                    items.length;
          items[index]?.focus();
        }}
      >
        <MenuSurface ref={ref} variant="context">
          <MenuPanel label="Menu">
            {request.items.map((item) => {
              if (item.separator)
                return (
                  <div
                    key={item.id}
                    className="mu-menu-separator"
                    role="separator"
                  />
                );
              const Icon = item.icon
                ? { globe: Globe, file: File, terminal: Terminal, box: Box }[
                    item.icon
                  ]
                : (
                    {
                      close: X,
                      horizontal: Columns2,
                      vertical: Rows2,
                      move:
                        item.label.includes("底部") ||
                        item.label.includes("bottom")
                          ? PanelBottom
                          : PanelRight,
                    } as Record<string, typeof X>
                  )[item.id];
              return (
                <MenuAction
                  key={item.id}
                  disabled={!!item.disabled}
                  icon={Icon ? <Icon size={16} /> : undefined}
                  onSelect={() => choose(item.id)}
                >
                  {item.label}
                </MenuAction>
              );
            })}
          </MenuPanel>
        </MenuSurface>
      </div>
    </UiProvider>
  );
}
const root = createRoot(document.getElementById("root")!);
root.render(<Popup />);
// This entry owns its root; dispose it before Vite evaluates the entry again.
if (import.meta.hot) import.meta.hot.dispose(() => root.unmount());
