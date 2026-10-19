import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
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
  Folder,
  ChevronRight,
  ChevronLeft,
  Plus,
  RefreshCw,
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
function MenuImage({ src, fallback }: { src: string; fallback: ReactNode }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  return failed ? (
    fallback
  ) : (
    <img
      className="menu-item-image"
      src={src}
      alt=""
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}
function Content({ id, request }: { id: number; request: PanelMenuRequest }) {
  const ref = useRef<HTMLDivElement>(null);
  const [submenu, setSubmenu] = useState<string | null>(null);
  const parent = request.items.find((item) => item.id === submenu);
  const items = parent?.children ?? request.items;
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
  }, [id, submenu]);
  const choose = (action: string | null) =>
    void window.modera.panelMenu.choose(id, action);
  return (
    <UiProvider style={request.tokens as CSSProperties}>
      <div
        className="menu-window"
        style={{ width: request.width ?? 256, outline: "none" }}
        tabIndex={-1}
        onContextMenu={(event) => event.preventDefault()}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            choose(null);
          }
          if (event.key === "ArrowLeft" && submenu) {
            event.preventDefault();
            setSubmenu(null);
            return;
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
        <MenuSurface
          ref={ref}
          variant={request.variant ?? "context"}
          className={request.maxHeight ? "menu-bounded" : undefined}
          style={
            request.maxHeight
              ? { maxHeight: request.maxHeight, overflowY: "auto" }
              : undefined
          }
        >
          <MenuPanel label="Menu">
            {parent?.children && (
              <>
                <MenuAction
                  icon={<ChevronLeft size={16} />}
                  onSelect={() => setSubmenu(null)}
                >
                  {parent.label}
                </MenuAction>
                <div className="mu-menu-separator" role="separator" />
              </>
            )}
            {items.map((raw) => {
              const item = raw as PanelMenuRequest["items"][number];
              if (item.separator)
                return (
                  <div
                    key={item.id}
                    className="mu-menu-separator"
                    role="separator"
                  />
                );
              if (item.controls)
                return (
                  <div
                    key={item.id}
                    className="menu-control-row"
                    role="group"
                    aria-label={item.label}
                  >
                    <span>{item.label}</span>
                    <div className="menu-control-buttons">
                      {item.controls.buttons.map((button, index) => (
                        <span key={button.id}>
                          {index === 1 && (
                            <output>{item.controls!.value}</output>
                          )}
                          <button
                            type="button"
                            aria-label={button.label}
                            title={button.label}
                            disabled={item.disabled || button.disabled}
                            onClick={() =>
                              void window.modera.panelMenu.action(id, button.id)
                            }
                          >
                            {index === 0 ? (
                              "−"
                            ) : index === 1 ? (
                              <Plus size={15} />
                            ) : (
                              <RefreshCw size={15} />
                            )}
                          </button>
                        </span>
                      ))}
                    </div>
                  </div>
                );
              const Icon = item.icon
                ? {
                    globe: Globe,
                    file: File,
                    terminal: Terminal,
                    box: Box,
                    folder: Folder,
                  }[item.icon]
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
                  icon={
                    item.image ? (
                      <MenuImage
                        src={item.image}
                        fallback={Icon ? <Icon size={16} /> : null}
                      />
                    ) : Icon ? (
                      <Icon size={16} />
                    ) : undefined
                  }
                  onSelect={() =>
                    item.children ? setSubmenu(item.id) : choose(item.id)
                  }
                >
                  {item.children ? (
                    <span className="menu-submenu-label">
                      {item.label}
                      <ChevronRight size={14} />
                    </span>
                  ) : (
                    item.label
                  )}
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
