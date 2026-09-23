import { localizeMetadata } from "@modera/contracts";
import { useEffect, useRef, useState, useCallback } from "react";
import { useTranslation } from "react-i18next";
import {
  X,
  Plus,
  PanelRight,
  Globe,
  Terminal,
  File,
  Box,
  Maximize2,
  Minimize2,
} from "lucide-react";
import { usePanels, type PanelTab } from "./PanelProvider";
import { PanelBoundary } from "./PanelBoundary";
import { usePluginView } from "../plugin-ui/usePluginView";
import { PluginView } from "../plugin-ui/PluginView";
import "./panels.css";
import { PluginFrontend } from "../plugin-ui/PluginFrontend";
import { usePluginUi } from "../plugin-ui/PluginUiProvider";

function StagePanelTarget({ id }: { id: string }) {
  const { setStageTarget } = usePanels();
  const target = useCallback(
    (element: HTMLDivElement | null) => setStageTarget(id, element),
    [id, setStageTarget],
  );
  return (
    <div ref={target} className="stage-panel-target" data-stage-panel={id} />
  );
}
function PanelContent({ tab }: { tab: PanelTab }) {
  return tab.stageId ? (
    <StagePanelTarget id={tab.stageId} />
  ) : (
    <PluginPanelContent tab={tab} />
  );
}
function PluginPanelContent({ tab }: { tab: PanelTab }) {
  const { i18n } = useTranslation();
  const { view, error, busy, act } = usePluginView(
    tab.id,
    undefined,
    undefined,
    tab.resource,
    tab.sessionId,
  );
  return (
    <>
      {error && <p role="alert">{error}</p>}
      {view &&
        (tab.frontend ? (
          <PluginFrontend
            panel
            request={{
              id: tab.id,
              sessionId: tab.sessionId,
              locale: i18n.language,
              ...(tab.resource ? { resource: tab.resource } : {}),
            }}
          />
        ) : (
          <PluginView nodes={view.children} busy={busy} act={act} />
        ))}
    </>
  );
}
export function PanelDock({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  const { tabs, active, select, close, visible, toggle, open } = usePanels();
  const { descriptors } = usePluginUi();
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const [width, setWidth] = useState<number>();
  const [expanded, setExpanded] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [newPanelOpen, setNewPanelOpen] = useState(false);
  const newPanelMenu = useRef<HTMLDivElement>(null);
  const stopDrag = useRef<(() => void) | null>(null);
  const dockRef = useRef<HTMLElement>(null);
  useEffect(() => () => stopDrag.current?.(), []);
  useEffect(() => {
    if (!newPanelOpen) return;
    const closeMenu = (event: PointerEvent) => {
      if (!newPanelMenu.current?.contains(event.target as Node))
        setNewPanelOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setNewPanelOpen(false);
    };
    window.addEventListener("pointerdown", closeMenu);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("pointerdown", closeMenu);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [newPanelOpen]);
  const tab = tabs.find((item) => item.key === active);
  const launch = (id: string, title: string) => {
    const descriptor = descriptors.find((item) => item.id === id);
    open(
      id,
      title,
      descriptor?.launcher?.multiple
        ? JSON.stringify({ instanceKey: crypto.randomUUID() })
        : undefined,
    );
  };
  return (
    <div className="panel-layout" data-panel-resizing={dragging || undefined}>
      <div
        className="panel-primary"
        style={{ display: visible && expanded ? "none" : undefined }}
      >
        {children}
      </div>
      <div style={{ display: visible ? "contents" : "none" }}>
        {
          <>
            <div
              className="panel-resize"
              style={{ display: expanded ? "none" : undefined }}
              aria-valuenow={width}
              aria-valuemin={280}
              role="separator"
              aria-label={zh ? "调整面板宽度" : "Resize panel"}
              aria-orientation="vertical"
              tabIndex={0}
              onKeyDown={(event) => {
                if (event.key !== "ArrowLeft" && event.key !== "ArrowRight")
                  return;
                const dock = dockRef.current;
                const layout = dock?.closest(".panel-layout");
                if (!dock || !layout) return;
                const maximum = layout.getBoundingClientRect().width * 0.72;
                setWidth(
                  Math.min(
                    maximum,
                    Math.max(
                      280,
                      dock.getBoundingClientRect().width +
                        (event.key === "ArrowLeft" ? 20 : -20),
                    ),
                  ),
                );
              }}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                stopDrag.current?.();
                event.preventDefault();
                const layout = event.currentTarget.closest(
                  ".panel-layout",
                ) as HTMLElement;
                const dock = dockRef.current!;
                const layoutRect = layout.getBoundingClientRect();
                let latestWidth = dock.getBoundingClientRect().width;
                const handle = event.currentTarget;
                const pointerId = event.pointerId;
                handle.setPointerCapture(pointerId);
                const accent = getComputedStyle(document.documentElement)
                  .getPropertyValue("--accent")
                  .trim();
                const showGuide = () => {
                  const x = Math.round(layoutRect.right - latestWidth);
                  layout.style.setProperty(
                    "--panel-resize-guide-x",
                    `${x - layoutRect.left}px`,
                  );
                  window.modera.surfaces.resizeGuide({
                    x,
                    y: Math.round(layoutRect.top),
                    height: Math.round(layoutRect.height),
                    ...(/^#[0-9a-fA-F]{3,8}$/.test(accent) ? { accent } : {}),
                  });
                };
                setDragging(true);
                showGuide();
                const move = (e: PointerEvent) => {
                  latestWidth = Math.round(
                    Math.min(
                      layoutRect.width * 0.72,
                      Math.max(280, layoutRect.right - e.clientX),
                    ),
                  );
                  // Plugin panels are native WebContentsViews rather than DOM
                  // content. Keep them stable during the
                  // gesture and move only a lightweight preview guide.
                  showGuide();
                };
                const end = () => {
                  setWidth(latestWidth);
                  setDragging(false);
                  layout.style.removeProperty("--panel-resize-guide-x");
                  window.modera.surfaces.resizeGuide(null);
                  if (handle.hasPointerCapture(pointerId))
                    handle.releasePointerCapture(pointerId);
                  window.removeEventListener("pointermove", move);
                  window.removeEventListener("pointerup", end);
                  window.removeEventListener("pointercancel", end);
                  window.removeEventListener("blur", end);
                  stopDrag.current = null;
                };
                stopDrag.current = end;
                window.addEventListener("pointermove", move);
                window.addEventListener("pointerup", end, { once: true });
                window.addEventListener("pointercancel", end, { once: true });
                window.addEventListener("blur", end, { once: true });
              }}
            />
            <aside
              ref={dockRef}
              className="panel-dock"
              style={{
                width: expanded ? "100%" : width ? `${width}px` : "44%",
              }}
              aria-label={zh ? "扩展面板" : "Extension panel"}
            >
              <div className="panel-tabs" role="tablist">
                <div className="panel-new" ref={newPanelMenu}>
                  <button
                    className="panel-toggle panel-new-button"
                    onClick={() => setNewPanelOpen((value) => !value)}
                    aria-label={zh ? "新建面板" : "New panel"}
                    aria-haspopup="menu"
                    aria-expanded={newPanelOpen}
                  >
                    <Plus size={16} />
                  </button>
                  {newPanelOpen && (
                    <div className="panel-new-menu" role="menu">
                      {descriptors
                        .filter(
                          (item) => item.slot === "panel" && item.launcher,
                        )
                        .map((item) => {
                          const label = localizeMetadata(
                            item.launcher!,
                            i18n.language,
                          );
                          const Icon = {
                            globe: Globe,
                            terminal: Terminal,
                            file: File,
                            box: Box,
                          }[item.launcher!.icon ?? "box"];
                          return (
                            <button
                              type="button"
                              role="menuitem"
                              key={item.id}
                              onClick={() => {
                                launch(item.id, label.title);
                                setNewPanelOpen(false);
                              }}
                            >
                              {item.launcher!.image ? (
                                <img
                                  src={item.launcher!.image}
                                  width={22}
                                  height={22}
                                  alt=""
                                />
                              ) : (
                                <Icon size={15} />
                              )}
                              <span>{label.title}</span>
                            </button>
                          );
                        })}
                      {!descriptors.some(
                        (item) => item.slot === "panel" && item.launcher,
                      ) && (
                        <p>{zh ? "没有可用的面板" : "No panels available"}</p>
                      )}
                    </div>
                  )}
                </div>
                {tabs.map((item) => (
                  <div
                    key={item.key}
                    className={
                      item.key === active ? "panel-tab active" : "panel-tab"
                    }
                  >
                    <button
                      role="tab"
                      aria-selected={item.key === active}
                      onClick={() => select(item.key)}
                      title={item.title}
                    >
                      {item.id.includes("terminal") && <Terminal size={13} />}
                      {descriptors.find(
                        (descriptor) => descriptor.id === item.id,
                      )?.launcher?.image && (
                        <img
                          src={
                            descriptors.find(
                              (descriptor) => descriptor.id === item.id,
                            )!.launcher!.image
                          }
                          width={19}
                          height={19}
                          alt=""
                        />
                      )}
                      {item.title}
                    </button>
                    <button
                      aria-label={zh ? "关闭标签" : "Close tab"}
                      onClick={() => close(item.key)}
                    >
                      <X size={13} />
                    </button>
                  </div>
                ))}
                <button
                  className="panel-toggle"
                  style={{ marginLeft: "auto" }}
                  aria-label={
                    expanded
                      ? zh
                        ? "还原侧栏"
                        : "Restore sidebar"
                      : zh
                        ? "展开侧栏"
                        : "Expand sidebar"
                  }
                  aria-pressed={expanded}
                  onClick={() => setExpanded((v) => !v)}
                >
                  {expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
                </button>
                <button
                  className="panel-toggle"
                  onClick={toggle}
                  aria-label={zh ? "收起侧栏" : "Hide sidebar"}
                >
                  <PanelRight size={16} />
                </button>
              </div>
              {!tab && (
                <div className="panel-launcher">
                  {descriptors
                    .filter((item) => item.slot === "panel" && item.launcher)
                    .map((item) => {
                      const label = localizeMetadata(
                        item.launcher!,
                        i18n.language,
                      );
                      const Icon = {
                        globe: Globe,
                        terminal: Terminal,
                        file: File,
                        box: Box,
                      }[item.launcher!.icon ?? "box"];
                      return (
                        <button
                          key={item.id}
                          onClick={() => launch(item.id, label.title)}
                        >
                          {item.launcher!.image ? (
                            <img
                              src={item.launcher!.image}
                              width={32}
                              height={32}
                              alt=""
                            />
                          ) : (
                            <Icon size={17} />
                          )}
                          <span>
                            {label.title}
                            {label.description && (
                              <small>{label.description}</small>
                            )}
                          </span>
                          <span className="panel-launch-arrow">↗</span>
                        </button>
                      );
                    })}
                  {!descriptors.some((item) => item.launcher) && (
                    <p>
                      {zh
                        ? "启用提供侧栏面板的插件后，可在这里打开。"
                        : "Enable a plugin with sidebar actions to get started."}
                    </p>
                  )}
                </div>
              )}
              {tabs.map((item) => (
                <div
                  key={item.key}
                  className="panel-content"
                  role="tabpanel"
                  style={{ display: item.key === active ? undefined : "none" }}
                >
                  <PanelBoundary
                    key={item.key}
                    fallback={
                      zh
                        ? "面板暂时不可用，对话不受影响。"
                        : "Panel unavailable. Your conversation is unaffected."
                    }
                  >
                    <PanelContent key={item.key} tab={item} />
                  </PanelBoundary>
                </div>
              ))}
            </aside>
          </>
        }
      </div>
    </div>
  );
}
