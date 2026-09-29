import { localizeMetadata } from "@modera/contracts";
import { useEffect, useRef, useState, useCallback } from "react";
import { useTranslation } from "react-i18next";
import {
  Plus,
  PanelRight,
  Globe,
  Terminal,
  File,
  Box,
  Maximize2,
  Minimize2,
  X,
} from "lucide-react";
import { usePanels, type PanelTab } from "./PanelProvider";
import { PanelBoundary } from "./PanelBoundary";
import { usePluginView } from "../plugin-ui/usePluginView";
import { PluginView } from "../plugin-ui/PluginView";
import "./panels.css";
import { PluginFrontend } from "../plugin-ui/PluginFrontend";
import { usePluginUi } from "../plugin-ui/PluginUiProvider";
import {
  PanelDockAction,
  PanelDockContent,
  PanelDockHeader,
  PanelDockLauncher,
  PanelDockSurface,
  PanelDockTab,
  PanelDockToolbar,
  PanelResizeHandle,
  MenuAction,
  MenuPanel,
  PopoverMorph,
  ActionTile,
} from "@modera/ui";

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
  const { tabs, active, select, close, closeSide, visible, toggle, open } =
    usePanels();
  const { descriptors } = usePluginUi();
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const [width, setWidth] = useState<number>();
  const [expanded, setExpanded] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [newPanelOpen, setNewPanelOpen] = useState(false);
  const [tabMenu, setTabMenu] = useState<{
    key: string;
    x: number;
    y: number;
  } | null>(null);
  const newPanelButton = useRef<HTMLButtonElement>(null);
  const stopDrag = useRef<(() => void) | null>(null);
  const dockRef = useRef<HTMLElement>(null);
  useEffect(() => () => stopDrag.current?.(), []);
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
            <PanelResizeHandle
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
            <PanelDockSurface
              ref={dockRef}
              className="panel-dock"
              style={{
                width: expanded ? "100%" : width ? `${width}px` : "44%",
              }}
              aria-label={zh ? "扩展面板" : "Extension panel"}
            >
              <PanelDockHeader role="tablist">
                <div className="panel-new">
                  <PanelDockAction
                    ref={newPanelButton}
                    onClick={() => setNewPanelOpen((value) => !value)}
                    aria-label={zh ? "新建面板" : "New panel"}
                    aria-haspopup="menu"
                    aria-expanded={newPanelOpen}
                  >
                    <Plus size={16} />
                  </PanelDockAction>
                  <PopoverMorph open={newPanelOpen} onOpenChange={setNewPanelOpen} anchor={newPanelButton.current}>
                    <MenuPanel label={zh ? "选择面板" : "Choose panel"}>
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
                            <MenuAction
                              key={item.id}
                              onSelect={() => {
                                launch(item.id, label.title);
                                setNewPanelOpen(false);
                              }}
                              icon={item.launcher!.image ? (
                                <img src={item.launcher!.image} width={22} height={22} alt="" />
                              ) : (
                                <Icon size={15} />
                              )}
                            >
                              {label.title}
                            </MenuAction>
                          );
                        })}
                      {!descriptors.some(
                        (item) => item.slot === "panel" && item.launcher,
                      ) && (
                        <p>{zh ? "没有可用的面板" : "No panels available"}</p>
                      )}
                    </MenuPanel>
                  </PopoverMorph>
                </div>
                {tabs.map((item) => (
                  <div
                    key={item.key}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      setTabMenu({ key: item.key, x: event.clientX, y: event.clientY });
                    }}
                  >
                    <PanelDockTab
                    active={item.key === active}
                    onSelect={() => select(item.key)}
                    onClose={() => close(item.key)}
                    closeLabel={zh ? "关闭标签" : "Close tab"}
                    title={item.title}
                    icon={<>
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
                    </>}
                  >
                    {item.title}
                    </PanelDockTab>
                  </div>
                ))}
                <PanelDockToolbar>
                <PanelDockAction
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
                </PanelDockAction>
                <PanelDockAction
                  onClick={toggle}
                  aria-label={zh ? "收起侧栏" : "Hide sidebar"}
                >
                  <PanelRight size={16} />
                </PanelDockAction>
                </PanelDockToolbar>
              </PanelDockHeader>
              {!tab && (
                <PanelDockLauncher className="panel-launcher">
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
                        <ActionTile
                          key={item.id}
                          onClick={() => launch(item.id, label.title)}
                          icon={item.launcher!.image ? (
                            <img
                              src={item.launcher!.image}
                              width={32}
                              height={32}
                              alt=""
                            />
                          ) : (
                            <Icon size={17} />
                          )}
                          title={label.title}
                          {...(label.description
                            ? { description: label.description }
                            : {})}
                        />
                      );
                    })}
                  {!descriptors.some((item) => item.launcher) && (
                    <p>
                      {zh
                        ? "启用提供侧栏面板的插件后，可在这里打开。"
                        : "Enable a plugin with sidebar actions to get started."}
                    </p>
                  )}
                </PanelDockLauncher>
              )}
              {tabs.map((item) => (
                <PanelDockContent
                  key={item.key}
                  className="panel-content"
                  active={item.key === active}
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
                </PanelDockContent>
              ))}
            </PanelDockSurface>
            <PopoverMorph open={!!tabMenu} onOpenChange={() => setTabMenu(null)} anchor={tabMenu ? { x: tabMenu.x, y: tabMenu.y } : null}>
              <MenuPanel label={zh ? "标签操作" : "Tab actions"}>
                <MenuAction icon={<X size={15} />} onSelect={() => { if (tabMenu) close(tabMenu.key); setTabMenu(null); }}>{zh ? "关闭标签" : "Close tab"}</MenuAction>
                <MenuAction disabled={!tabMenu || tabs.findIndex(item => item.key === tabMenu.key) === 0} onSelect={() => { if (tabMenu) closeSide(tabMenu.key, "left"); setTabMenu(null); }}>{zh ? "关闭左侧标签" : "Close tabs to the left"}</MenuAction>
                <MenuAction disabled={!tabMenu || tabs.findIndex(item => item.key === tabMenu.key) === tabs.length - 1} onSelect={() => { if (tabMenu) closeSide(tabMenu.key, "right"); setTabMenu(null); }}>{zh ? "关闭右侧标签" : "Close tabs to the right"}</MenuAction>
              </MenuPanel>
            </PopoverMorph>
          </>
        }
      </div>
    </div>
  );
}
