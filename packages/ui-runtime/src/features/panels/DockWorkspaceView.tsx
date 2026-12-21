import {
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { PanelResizeHandle } from "@yomni/ui/panel-dock";
import { usePanels } from "./PanelProvider";
import {
  regionForPane,
  visibleExpandedPane,
  type DockRegion,
} from "./dock-layout";
import {
  rightRegionDragAction,
  rightRegionBounds,
  rightRegionFits,
  RIGHT_PANEL_MIN_WIDTH,
  MAIN_CONTENT_MIN_WIDTH,
  PANEL_RESIZER_WIDTH,
  rightRegionDragWidth,
  visibleExpandedRegion,
} from "./dock-region-resize";
import { DockTreeView } from "./DockTreeView";
import { PersistentTabContent } from "./PersistentTabContent";
import { useBottomPanelToggle } from "./use-bottom-panel-toggle";
import "./panels.css";

export function DockWorkspaceView({ children }: { children: React.ReactNode }) {
  useBottomPanelToggle();
  const panels = usePanels();
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const rightRatio = panels.layout.rightRatio ?? 0.4;
  const bottomRatio = panels.layout.bottomRatio ?? 0.35;
  const requestedExpanded = panels.layout.expandedRegion ?? null;
  const setRightRatio = (next: React.SetStateAction<number>) =>
    panels.geometry({
      rightRatio: typeof next === "function" ? next(rightRatio) : next,
    });
  const setBottomRatio = (next: React.SetStateAction<number>) =>
    panels.geometry({
      bottomRatio: typeof next === "function" ? next(bottomRatio) : next,
    });
  const setExpanded = (next: React.SetStateAction<DockRegion | null>) =>
    panels.geometry({
      expandedRegion:
        typeof next === "function" ? next(requestedExpanded) : next,
    });
  const expandedPane = visibleExpandedPane(panels.layout);
  const expanded = expandedPane
    ? regionForPane(panels.layout, expandedPane)!
    : visibleExpandedRegion(panels.layout, requestedExpanded);
  useEffect(() => {
    if (panels.layout.expandedPane && !expandedPane)
      panels.geometry({ expandedPane: null });
  }, [panels.layout.expandedPane, expandedPane]);
  useEffect(() => {
    if (
      requestedExpanded &&
      !expanded &&
      !(requestedExpanded === "right" && panels.rightAutoHidden)
    )
      setExpanded(null);
  }, [requestedExpanded, expanded, panels.rightAutoHidden]);
  const [resizing, setResizing] = useState<DockRegion | null>(null);
  const [rightDragWidth, setRightDragWidth] = useState<number | null>(null);
  const [rightDragExpanded, setRightDragExpanded] = useState(false);
  const upperRef = useRef<HTMLDivElement>(null);
  const layoutRef = useRef<HTMLDivElement>(null);
  // A restored width belongs to another layout. Tweening it from the
  // previous session rewraps the transcript and composer every frame.
  // Keep the normal easing for a user's own show/hide action.
  useLayoutEffect(() => {
    const layout = layoutRef.current;
    if (!layout) return;
    layout.setAttribute("data-restoring-layout", "");
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => layout.removeAttribute("data-restoring-layout"));
    });
    return () => {
      cancelAnimationFrame(frame);
      layout.removeAttribute("data-restoring-layout");
    };
  }, [panels.workspaceKey, panels.restoredLayout]);
  const parking = useRef<HTMLDivElement>(null);
  const stopDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => stopDrag.current?.(), []);
  const { canSplitRightRegion, setCanSplitRightRegion } = panels;
  useLayoutEffect(() => {
    const upper = upperRef.current;
    if (!upper) return;
    // A restored panel mounts while the transcript is changing. Reuse
    // this observer's box instead of forcing layout in each portal effect.
    const measure = ({ width, height }: DOMRectReadOnly) => {
      setCanSplitRightRegion(rightRegionFits(width));
      const host = parking.current;
      if (host && width > 0 && height > 0) {
        host.dataset.dockWidth = String(width);
        host.dataset.dockHeight = String(height);
      }
    };
    measure(upper.getBoundingClientRect());
    const observer = new ResizeObserver(([entry]) => {
      if (entry) measure(entry.contentRect);
    });
    observer.observe(upper);
    return () => observer.disconnect();
  }, [setCanSplitRightRegion]);
  const rightVisible =
    panels.layout.visible.right &&
    !!panels.layout.regions.right &&
    !(expandedPane && expanded === "bottom");
  const bottomVisible =
    panels.layout.visible.bottom &&
    !!panels.layout.regions.bottom &&
    (expanded === null || expanded === "bottom");
  const rightExpanded =
    rightVisible &&
    (rightDragWidth !== null ? rightDragExpanded : expanded === "right");
  const rightResizable =
    rightVisible && !panels.rightNarrowExpanded && canSplitRightRegion;
  const resizeRegion = (
    region: DockRegion,
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (event.button !== 0) return;
    stopDrag.current?.();
    event.preventDefault();
    const handle = event.currentTarget;
    const pointerId = event.pointerId;
    handle.setPointerCapture(pointerId);
    const upper = upperRef.current!;
    const layout = layoutRef.current!;
    const upperRect = upper.getBoundingClientRect();
    const layoutRect = layout.getBoundingClientRect();
    const rightBounds = rightRegionBounds(upperRect.width);
    let nextSize =
      region === "right"
        ? upperRect.width * rightRatio
        : layoutRect.height * bottomRatio;
    let requestedSize = nextSize;
    let moved = false;
    const draw = () => {
      if (region === "right") {
        setRightDragWidth(rightRegionDragWidth(requestedSize, upperRect.width));
        setRightDragExpanded(
          rightRegionDragAction(requestedSize, upperRect.width) === "expand",
        );
      } else setBottomRatio(nextSize / layoutRect.height);
    };
    setResizing(region);
    const update = (move: PointerEvent) => {
      if (move.pointerId !== pointerId) return;
      moved = true;
      requestedSize = upperRect.right - move.clientX;
      nextSize =
        region === "right"
          ? Math.max(
              rightBounds.minimum,
              Math.min(rightBounds.maximum, upperRect.right - move.clientX),
            )
          : Math.max(
              Math.min(180, layoutRect.height * 0.4),
              Math.min(
                layoutRect.height * 0.72,
                layoutRect.bottom - move.clientY,
              ),
            );
      draw();
    };
    const done = (event?: Event) => {
      if (event instanceof PointerEvent && event.pointerId !== pointerId)
        return;
      if (handle.hasPointerCapture(pointerId))
        handle.releasePointerCapture(pointerId);
      if (region === "right") {
        const action = rightRegionDragAction(requestedSize, upperRect.width);
        if (moved && event?.type === "pointerup") {
          setExpanded(action === "expand" ? "right" : null);
          if (action === "hide") panels.toggleRegion("right");
        }
        if (!moved || action === "resize")
          setRightRatio(nextSize / upperRect.width);
        else setRightRatio(rightRatio);
      } else setBottomRatio(nextSize / layoutRect.height);
      setResizing(null);
      setRightDragWidth(null);
      setRightDragExpanded(false);
      window.removeEventListener("pointermove", update);
      window.removeEventListener("pointerup", done);
      window.removeEventListener("pointercancel", done);
      window.removeEventListener("blur", done);
      stopDrag.current = null;
    };
    stopDrag.current = done;
    window.addEventListener("pointermove", update);
    window.addEventListener("pointerup", done);
    window.addEventListener("pointercancel", done);
    window.addEventListener("blur", done, { once: true });
  };
  return (
    <div
      ref={layoutRef}
      className="panel-workspace-layout panel-layout"
      data-resize-region={resizing ?? undefined}
      data-right-visible={rightVisible || undefined}
      data-right-expanded={rightExpanded || undefined}
      data-expanded-pane={!!expandedPane || undefined}
    >
      <div ref={upperRef} className="panel-upper">
        <div
          className="panel-main-column"
          style={{
            display:
              expanded === "right" && rightDragWidth === null
                ? "none"
                : undefined,
          }}
        >
          <div
            className="panel-primary"
            style={{
              display:
                expanded === "bottom" ||
                (expanded === "right" && rightDragWidth === null)
                  ? "none"
                  : undefined,
            }}
          >
            {children}
          </div>
          {bottomVisible && (
            <>
              <PanelResizeHandle
                className="panel-region-resize panel-region-resize-bottom"
                role="separator"
                tabIndex={0}
                aria-label={zh ? "调整底部面板高度" : "Resize bottom panel"}
                aria-orientation="horizontal"
                style={{ display: expanded === "bottom" ? "none" : undefined }}
                onPointerDown={(event) => resizeRegion("bottom", event)}
                onKeyDown={(event) => {
                  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                    event.preventDefault();
                    setBottomRatio((value) =>
                      Math.max(
                        0.15,
                        Math.min(
                          0.72,
                          value + (event.key === "ArrowUp" ? 0.02 : -0.02),
                        ),
                      ),
                    );
                  }
                }}
              />
              <div
                className="panel-region panel-region-bottom"
                style={{ height: expanded ? "100%" : `${bottomRatio * 100}%` }}
              >
                <DockTreeView
                  node={panels.layout.regions.bottom!}
                  region="bottom"
                />
              </div>
            </>
          )}
        </div>
        {panels.layout.regions.right && (
          <>
            <PanelResizeHandle
              className="panel-region-resize"
              role="separator"
              tabIndex={0}
              aria-label={zh ? "调整面板宽度" : "Resize panel"}
              aria-orientation="vertical"
              style={{
                flexBasis: rightResizable ? 8 : 0,
                overflow: rightResizable ? "visible" : "hidden",
              }}
              inert={!rightResizable}
              onPointerDown={(event) => resizeRegion("right", event)}
              onKeyDown={(event) => {
                if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                  event.preventDefault();
                  const available =
                    upperRef.current!.getBoundingClientRect().width;
                  const bounds = rightRegionBounds(available);
                  setRightRatio((value) =>
                    Math.max(
                      bounds.minimum / available,
                      Math.min(
                        bounds.maximum / available,
                        value + (event.key === "ArrowLeft" ? 0.02 : -0.02),
                      ),
                    ),
                  );
                  setExpanded(null);
                }
              }}
            />
            <div
              className="panel-region panel-region-right panel-dock"
              inert={!rightVisible || rightDragWidth === 0}
              data-hidden={!rightVisible || rightDragWidth === 0 || undefined}
              style={{
                width: !rightVisible
                  ? 0
                  : rightDragWidth !== null
                    ? `${rightDragWidth}px`
                    : expanded === "right"
                      ? "100%"
                      : `clamp(${RIGHT_PANEL_MIN_WIDTH}px, ${rightRatio * 100}%, max(${RIGHT_PANEL_MIN_WIDTH}px, calc(100% - ${MAIN_CONTENT_MIN_WIDTH + PANEL_RESIZER_WIDTH}px)))`,
              }}
            >
              <DockTreeView
                node={panels.layout.regions.right!}
                region="right"
              />
            </div>
          </>
        )}
      </div>
      <div ref={parking} className="panel-portal-host" inert data-panel-parking />
      <DockContents parking={parking} />
    </div>
  );
}

function DockContents({ parking }: { parking: React.RefObject<HTMLDivElement | null> }) {
  const panels = usePanels();
  const { subscribe, getSnapshot } = panels.preparedSlots;
  const prepared = useSyncExternalStore(subscribe, getSnapshot);
  // A promoted slot keeps its key and mount. Selection takes precedence
  // even before the queued speculative read is released in a layout effect.
  const retained = panels.retained.filter(({ workspaceKey, tab }) =>
    !tab.stageId || workspaceKey === panels.workspaceKey);
  const entries = prepared.length ? [
    ...retained,
    ...prepared.filter(({ workspaceKey }) =>
      workspaceKey !== panels.workspaceKey &&
      !retained.some(entry => entry.workspaceKey === workspaceKey)),
  ] : retained;
  return entries.map(({ workspaceKey, tab }, index) => (
    <PersistentTabContent
      key={`${workspaceKey}:${tab.key}:${tab.instance ?? ""}`}
      workspaceKey={workspaceKey}
      tab={tab}
      parking={parking}
      layoutRevision={panels.layout}
      preparing={index >= retained.length}
    />
  ));
}
