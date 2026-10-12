import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { UiProvider, MenuSurface, MenuPanel, MenuAction } from "@modera/ui";
import {
  X,
  PanelBottom,
  PanelRight,
  Columns2,
  Rows2,
  File,
  Globe,
  Terminal,
  Box,
} from "@modera/ui/icons";
import type { PanelMenuRequest } from "@modera/contracts";
import "@modera/ui/styles.css";
import "./panel-menu-overlay.css";

export function PanelMenuOverlay() {
  const [request, setRequest] = useState<PanelMenuRequest>();
  const panel = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number }>();
  useEffect(() => {
    document.documentElement.classList.add("panel-menu-overlay-document");
    void window.modera.panelMenu.state().then(setRequest);
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") void window.modera.panelMenu.choose(null);
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      const items = Array.from(
        panel.current?.querySelectorAll<HTMLButtonElement>(
          '[role="menuitem"]:not(:disabled)',
        ) ?? [],
      );
      if (!items.length) return;
      event.preventDefault();
      const current = items.indexOf(
        document.activeElement as HTMLButtonElement,
      );
      const index =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? items.length - 1
            : (current + (event.key === "ArrowDown" ? 1 : -1) + items.length) %
              items.length;
      items[index]?.focus();
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, []);
  useLayoutEffect(() => {
    if (!request || !panel.current) return;
    const measure = () => {
      if (!panel.current || innerWidth <= 16 || innerHeight <= 16) return;
      const { width, height } = panel.current.getBoundingClientRect();
      if (!width || !height) return;
      const left = Math.max(8, Math.min(request.x, innerWidth - width - 8));
      const top = Math.max(8, Math.min(request.y, innerHeight - height - 8));
      setPosition((current) =>
        current?.left === left && current.top === top ? current : { left, top },
      );
    };
    // Development CSS and native viewport notifications can arrive after mount.
    const observer = new ResizeObserver(measure);
    observer.observe(panel.current);
    observer.observe(document.documentElement);
    window.addEventListener("resize", measure);
    measure();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [request]);
  const positioned = !!position;
  useEffect(() => {
    if (!positioned) return;
    void window.modera.panelMenu.ready().then(() => {
      panel.current
        ?.querySelector<HTMLButtonElement>("button:not(:disabled)")
        ?.focus({ preventScroll: true });
    });
  }, [positioned]);
  if (!request) return null;
  const icons = {
    close: X,
    bottom: PanelBottom,
    right: PanelRight,
    columns: Columns2,
    rows: Rows2,
    file: File,
    globe: Globe,
    terminal: Terminal,
    box: Box,
  };
  return (
    <UiProvider style={{ ...request.tokens, height: "100%" } as CSSProperties}>
      <div
        className="panel-menu-overlay"
        onPointerDown={() => void window.modera.panelMenu.choose(null)}
        onContextMenu={(event) => event.preventDefault()}
      >
        <MenuSurface
          ref={panel}
          variant={request.variant}
          style={{
            position: "absolute",
            left: position?.left ?? request.x,
            top: position?.top ?? request.y,
            visibility: position ? "visible" : "hidden",
            maxHeight: "calc(100vh - 16px)",
            overflowY: "auto",
          }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <MenuPanel label={request.label}>
            {request.items.map((item) => {
              const Icon = item.icon ? icons[item.icon] : null;
              return (
                <MenuAction
                  key={item.id}
                  disabled={!!item.disabled}
                  icon={
                    item.image ? (
                      <img src={item.image} width={20} height={20} alt="" />
                    ) : Icon ? (
                      <Icon size={16} />
                    ) : undefined
                  }
                  onSelect={() => void window.modera.panelMenu.choose(item.id)}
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
