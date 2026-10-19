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
import { Tooltip } from "@modera/ui/tooltip";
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
  const childRef = useRef<HTMLDivElement>(null);
  const focusChild = useRef(false);
  const [childTop, setChildTop] = useState(8);
  const parent = request.items.find((item) => item.id === submenu);
  const items = request.items;
  const reserve = request.items.some((item) => item.children?.length) ? 220 : 0;
  const returnToParent = () => {
    const trigger = Array.from(
      ref.current?.querySelectorAll<HTMLElement>("[data-menu-branch]") ?? [],
    )
      .find((node) => node.dataset.menuBranch === submenu)
      ?.querySelector<HTMLButtonElement>("button");
    setSubmenu(null);
    trigger?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    if (!parent || !childRef.current) return;
    const row = Array.from(
      ref.current?.querySelectorAll<HTMLElement>("[data-menu-branch]") ?? [],
    ).find((node) => node.dataset.menuBranch === parent.id);
    setChildTop(
      Math.max(
        8,
        Math.min(
          row?.getBoundingClientRect().top ?? 8,
          window.innerHeight - childRef.current.offsetHeight - 8,
        ),
      ),
    );
    if (focusChild.current) {
      focusChild.current = false;
      childRef.current
        .querySelector<HTMLButtonElement>("button:not(:disabled)")
        ?.focus({ preventScroll: true });
    }
  }, [parent, submenu]);
  useLayoutEffect(() => {
    if (!ref.current) return;
    window.scrollTo(0, 0);
    let previousHeight = 0;
    const fit = () => {
      const height =
        Math.max(
          Math.ceil(ref.current?.getBoundingClientRect().height ?? 0),
          childRef.current?.offsetHeight ?? 0,
        ) + 16;
      if (height <= 16 || height === previousHeight) return;
      previousHeight = height;
      void window.modera.panelMenu.fit(id, height);
    };
    fit();
    if (document.activeElement === document.body)
      ref.current.parentElement?.focus({ preventScroll: true });
    const observer = new ResizeObserver(fit);
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [id, submenu]);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (!(event.target as Element).closest(".mu-menu-surface"))
        void window.modera.panelMenu.choose(id, null);
    };
    window.addEventListener("pointerdown", outside);
    return () => window.removeEventListener("pointerdown", outside);
  }, [id]);
  const choose = (action: string | null) =>
    void window.modera.panelMenu.choose(id, action);
  return (
    <UiProvider density="compact" style={request.tokens as CSSProperties}>
      <div
        className="menu-window"
        style={{
          width: request.width ?? 256,
          marginLeft: request.submenuSide === "right" ? 0 : reserve,
          outline: "none",
        }}
        onPointerDown={(event) => {
          if (!(event.target as Element).closest(".mu-menu-surface"))
            choose(null);
        }}
        tabIndex={-1}
        onContextMenu={(event) => event.preventDefault()}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            if (submenu) returnToParent();
            else choose(null);
          }
          if (event.key === "ArrowLeft" && submenu) {
            event.preventDefault();
            returnToParent();
            return;
          }
          if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key))
            return;
          event.preventDefault();
          const items = Array.from(
            (childRef.current?.contains(document.activeElement)
              ? childRef.current
              : ref.current
            )?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ??
              [],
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
                          <Tooltip content={button.label}>
                            <button
                              type="button"
                              aria-label={button.label}
                              disabled={item.disabled || button.disabled}
                              onClick={() =>
                                void window.modera.panelMenu.action(
                                  id,
                                  button.id,
                                )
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
                          </Tooltip>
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
                <div
                  key={item.id}
                  data-menu-branch={item.id}
                  className={
                    submenu === item.id ? "menu-branch-open" : undefined
                  }
                  onMouseEnter={() =>
                    setSubmenu(item.children && !item.disabled ? item.id : null)
                  }
                  onKeyDown={(event) => {
                    if (
                      event.key === "ArrowRight" &&
                      item.children &&
                      !item.disabled
                    ) {
                      event.preventDefault();
                      focusChild.current = true;
                      setSubmenu(item.id);
                      requestAnimationFrame(() => {
                        childRef.current
                          ?.querySelector<HTMLButtonElement>(
                            "button:not(:disabled)",
                          )
                          ?.focus({ preventScroll: true });
                      });
                    }
                  }}
                >
                  <MenuAction
                    hasPopup={item.children ? "menu" : undefined}
                    expanded={item.children ? submenu === item.id : undefined}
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
                </div>
              );
            })}
          </MenuPanel>
        </MenuSurface>
        {parent?.children && (
          <MenuSurface
            ref={childRef}
            variant={request.variant ?? "context"}
            className="menu-cascade"
            style={{
              position: "fixed",
              left:
                request.submenuSide === "right" ? (request.width ?? 256) : 8,
              top: childTop,
              width: 212,
              maxHeight: "calc(100vh - 16px)",
              overflowY: "auto",
            }}
          >
            <MenuPanel label={parent.label}>
              {parent.children.map((child) => (
                <MenuAction
                  key={child.id}
                  disabled={!!child.disabled || !!parent.disabled}
                  onSelect={() => choose(child.id)}
                >
                  {child.label}
                </MenuAction>
              ))}
            </MenuPanel>
          </MenuSurface>
        )}
      </div>
    </UiProvider>
  );
}
const root = createRoot(document.getElementById("root")!);
root.render(<Popup />);
// This entry owns its root; dispose it before Vite evaluates the entry again.
if (import.meta.hot) import.meta.hot.dispose(() => root.unmount());
