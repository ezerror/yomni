import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { PanelResizeHandle } from "@modera/ui";
import { usePanels } from "./PanelProvider";
import { type DockRegion } from "./dock-layout";
import { DockTreeView } from "./DockTreeView";
import { PersistentTabContent } from "./PersistentTabContent";
import "./panels.css";

export function DockWorkspaceView({ children }: { children: React.ReactNode }) {
  const panels = usePanels();
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const [rightWidth, setRightWidth] = useState(() => {
    const saved = Number(localStorage.getItem("modera:dock-right-width"));
    return Number.isFinite(saved) && saved >= 280 && saved <= 1200
      ? saved
      : 440;
  });
  const [bottomHeight, setBottomHeight] = useState(() => {
    const saved = Number(localStorage.getItem("modera:dock-bottom-height"));
    return Number.isFinite(saved) && saved >= 180 && saved <= 900 ? saved : 300;
  });
  useEffect(() => {
    localStorage.setItem("modera:dock-right-width", String(rightWidth));
  }, [rightWidth]);
  useEffect(() => {
    localStorage.setItem("modera:dock-bottom-height", String(bottomHeight));
  }, [bottomHeight]);
  const [expanded, setExpanded] = useState<DockRegion | null>(null);
  const [resizing, setResizing] = useState<DockRegion | null>(null);
  const upperRef = useRef<HTMLDivElement>(null);
  const layoutRef = useRef<HTMLDivElement>(null);
  const stopDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => stopDrag.current?.(), []);
  const rightVisible =
    panels.layout.visible.right &&
    !!panels.layout.regions.right &&
    (expanded === null || expanded === "right");
  const bottomVisible =
    panels.layout.visible.bottom &&
    !!panels.layout.regions.bottom &&
    (expanded === null || expanded === "bottom");
  const resizeRegion = (
    region: DockRegion,
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (event.button !== 0) return;
    stopDrag.current?.();
    event.preventDefault();
    const upper = upperRef.current!;
    const layout = layoutRef.current!;
    const upperRect = upper.getBoundingClientRect();
    const layoutRect = layout.getBoundingClientRect();
    let nextSize = region === "right" ? rightWidth : bottomHeight;
    const draw = () => {
      if (region === "right") {
        const x = Math.round(upperRect.right - nextSize);
        layout.style.setProperty("--dock-guide-x", `${x - layoutRect.left}px`);
        layout.style.setProperty(
          "--panel-resize-guide-x",
          `${x - layoutRect.left}px`,
        );
        window.modera.surfaces.resizeGuide({
          x,
          y: Math.round(upperRect.top),
          height: Math.round(upperRect.height),
        });
      } else
        layout.style.setProperty(
          "--dock-guide-y",
          `${layoutRect.height - nextSize}px`,
        );
    };
    setResizing(region);
    draw();
    const update = (move: PointerEvent) => {
      nextSize =
        region === "right"
          ? Math.max(
              280,
              Math.min(upperRect.width * 0.72, upperRect.right - move.clientX),
            )
          : Math.max(
              180,
              Math.min(
                layoutRect.height * 0.72,
                layoutRect.bottom - move.clientY,
              ),
            );
      draw();
    };
    const done = () => {
      if (region === "right") setRightWidth(nextSize);
      else setBottomHeight(nextSize);
      setResizing(null);
      layout.style.removeProperty(
        region === "right" ? "--dock-guide-x" : "--dock-guide-y",
      );
      layout.style.removeProperty("--panel-resize-guide-x");
      window.modera.surfaces.resizeGuide(null);
      window.removeEventListener("pointermove", update);
      window.removeEventListener("pointerup", done);
      window.removeEventListener("pointercancel", done);
      window.removeEventListener("blur", done);
      stopDrag.current = null;
    };
    stopDrag.current = done;
    window.addEventListener("pointermove", update);
    window.addEventListener("pointerup", done, { once: true });
    window.addEventListener("pointercancel", done, { once: true });
    window.addEventListener("blur", done, { once: true });
  };
  return (
    <div
      ref={layoutRef}
      className="panel-workspace-layout panel-layout"
      data-resize-region={resizing ?? undefined}
    >
      <div ref={upperRef} className="panel-upper">
        <div
          className="panel-primary"
          style={{ display: expanded ? "none" : undefined }}
        >
          {children}
        </div>
        {rightVisible && (
          <>
            <PanelResizeHandle
              className="panel-region-resize"
              role="separator"
              tabIndex={0}
              aria-label={zh ? "调整面板宽度" : "Resize panel"}
              aria-orientation="vertical"
              onPointerDown={(event) => resizeRegion("right", event)}
              onKeyDown={(event) => {
                if (event.key === "ArrowLeft" || event.key === "ArrowRight")
                  setRightWidth(
                    (value) => value + (event.key === "ArrowLeft" ? 20 : -20),
                  );
              }}
            />
            <div
              className="panel-region panel-region-right panel-dock"
              style={{ width: expanded ? "100%" : `${rightWidth}px` }}
            >
              <DockTreeView
                node={panels.layout.regions.right!}
                region="right"
                expanded={expanded === "right"}
                onExpand={() =>
                  setExpanded((current) =>
                    current === "right" ? null : "right",
                  )
                }
              />
            </div>
          </>
        )}
      </div>
      {bottomVisible && (
        <>
          <PanelResizeHandle
            className="panel-region-resize panel-region-resize-bottom"
            role="separator"
            tabIndex={0}
            aria-label={zh ? "调整底部面板高度" : "Resize bottom panel"}
            aria-orientation="horizontal"
            onPointerDown={(event) => resizeRegion("bottom", event)}
            onKeyDown={(event) => {
              if (event.key === "ArrowUp" || event.key === "ArrowDown")
                setBottomHeight(
                  (value) => value + (event.key === "ArrowUp" ? 20 : -20),
                );
            }}
          />
          <div
            className="panel-region panel-region-bottom"
            style={{ height: expanded ? "100%" : `${bottomHeight}px` }}
          >
            <DockTreeView
              node={panels.layout.regions.bottom!}
              region="bottom"
              expanded={expanded === "bottom"}
              onExpand={() =>
                setExpanded((current) =>
                  current === "bottom" ? null : "bottom",
                )
              }
            />
          </div>
        </>
      )}
      {panels.tabs.map((tab) => (
        <PersistentTabContent
          key={tab.key}
          tab={tab}
          layoutRevision={panels.layout}
        />
      ))}
    </div>
  );
}
