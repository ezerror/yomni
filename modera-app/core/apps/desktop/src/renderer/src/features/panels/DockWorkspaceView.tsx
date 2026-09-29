import { localizeMetadata } from "@modera/contracts";
import { createPortal } from "react-dom";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useTranslation } from "react-i18next";
import {
  Box,
  File,
  Globe,
  Grip,
  Maximize2,
  Minimize2,
  PanelBottom,
  PanelRight,
  Plus,
  Rows2,
  Columns2,
  Terminal,
  X,
} from "lucide-react";
import {
  ActionTile,
  MenuAction,
  MenuPanel,
  PanelDockAction,
  PanelDockContent,
  PanelDockHeader,
  PanelDockLauncher,
  PanelDockSurface,
  PanelDockTab,
  PanelDockToolbar,
  PanelResizeHandle,
  PopoverMorph,
} from "@modera/ui";
import { usePanels, type PanelTab } from "./PanelProvider";
import { type DockNode, type DockRegion } from "./dock-layout";
import { PanelBoundary } from "./PanelBoundary";
import { usePluginView } from "../plugin-ui/usePluginView";
import { PluginView } from "../plugin-ui/PluginView";
import { PluginFrontend } from "../plugin-ui/PluginFrontend";
import { usePluginUi } from "../plugin-ui/PluginUiProvider";
import "./panels.css";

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

/** Kept outside the split tree so changing groups never remounts native plugin pages. */
function PersistentTabContent({
  tab,
  layoutRevision,
}: {
  tab: PanelTab;
  layoutRevision: unknown;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const [host] = useState(() => {
    const element = document.createElement("div");
    element.className = "panel-mounted-content";
    return element;
  });
  useLayoutEffect(() => {
    const target = [
      ...document.querySelectorAll<HTMLElement>("[data-panel-target]"),
    ].find((element) => element.dataset.panelTarget === tab.key);
    if (target && host.parentElement !== target) {
      if (host.isConnected && "moveBefore" in target)
        (
          target as HTMLElement & {
            moveBefore(node: Node, child: Node | null): void;
          }
        ).moveBefore(host, null);
      else target.appendChild(host);
    }
  }, [host, tab.key, layoutRevision]);
  useEffect(() => () => host.remove(), [host]);
  return createPortal(
    <PanelBoundary
      fallback={
        zh
          ? "面板暂时不可用，对话不受影响。"
          : "Panel unavailable. Your conversation is unaffected."
      }
    >
      {tab.stageId ? (
        <StagePanelTarget id={tab.stageId} />
      ) : (
        <PluginPanelContent tab={tab} />
      )}
    </PanelBoundary>,
    host,
  );
}

function Pane({
  id,
  region,
  expanded,
  onExpand,
}: {
  id: string;
  region: DockRegion;
  expanded: boolean;
  onExpand: () => void;
}) {
  const panels = usePanels();
  const { descriptors } = usePluginUi();
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const keys = panels.layout.paneTabs[id] ?? [];
  const tabs = keys.flatMap((key) => {
    const tab = panels.tabs.find((item) => item.key === key);
    return tab ? [tab] : [];
  });
  const active = panels.layout.activeTabs[id] ?? "";
  const [menu, setMenu] = useState<{
    key: string;
    x: number;
    y: number;
  } | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const newButton = useRef<HTMLButtonElement>(null);
  const launch = (toolId: string, title: string) => {
    const descriptor = descriptors.find((item) => item.id === toolId);
    panels.focusPane(id);
    panels.open(
      toolId,
      title,
      descriptor?.launcher?.multiple
        ? JSON.stringify({ instanceKey: crypto.randomUUID() })
        : undefined,
    );
    setNewOpen(false);
  };
  const available = descriptors.filter(
    (item) => item.slot === "panel" && item.launcher,
  );
  const otherRegion: DockRegion = region === "right" ? "bottom" : "right";
  return (
    <PanelDockSurface
      className="panel-pane"
      data-pane-id={id}
      aria-label={
        zh
          ? `${region === "right" ? "右侧" : "底部"}面板组`
          : `${region} panel group`
      }
    >
      <PanelDockHeader
        role="tablist"
        aria-label={zh ? "面板标签" : "Panel tabs"}
      >
        <div className="panel-new">
          <PanelDockAction
            ref={newButton}
            aria-label={zh ? "新建面板" : "New panel"}
            aria-haspopup="menu"
            aria-expanded={newOpen}
            onClick={() => {
              panels.focusPane(id);
              setNewOpen((value) => !value);
            }}
          >
            <Plus size={16} />
          </PanelDockAction>
          <PopoverMorph
            open={newOpen}
            onOpenChange={setNewOpen}
            anchor={newButton.current}
          >
            <MenuPanel label={zh ? "选择面板" : "Choose panel"}>
              {available.map((item) => {
                const label = localizeMetadata(item.launcher!, i18n.language);
                const Icon = {
                  globe: Globe,
                  terminal: Terminal,
                  file: File,
                  box: Box,
                }[item.launcher!.icon ?? "box"];
                return (
                  <MenuAction
                    key={item.id}
                    icon={
                      item.launcher!.image ? (
                        <img
                          src={item.launcher!.image}
                          width={20}
                          height={20}
                          alt=""
                        />
                      ) : (
                        <Icon size={15} />
                      )
                    }
                    onSelect={() => launch(item.id, label.title)}
                  >
                    {label.title}
                  </MenuAction>
                );
              })}
              {!available.length && (
                <p>{zh ? "没有可用的面板" : "No panels available"}</p>
              )}
            </MenuPanel>
          </PopoverMorph>
        </div>
        <div className="panel-tab-strip">
          {tabs.map((tab) => (
            <div
              key={tab.key}
              className="panel-tab"
              onContextMenu={(event) => {
                event.preventDefault();
                setMenu({ key: tab.key, x: event.clientX, y: event.clientY });
              }}
            >
              <PanelDockTab
                active={tab.key === active}
                title={tab.title}
                onSelect={() => panels.select(tab.key)}
                onClose={() => panels.close(tab.key)}
                closeLabel={zh ? "关闭标签" : "Close tab"}
                icon={
                  tab.id.includes("terminal") ? (
                    <Terminal size={13} />
                  ) : descriptors.find((item) => item.id === tab.id)?.launcher
                      ?.image ? (
                    <img
                      src={
                        descriptors.find((item) => item.id === tab.id)!
                          .launcher!.image
                      }
                      width={19}
                      height={19}
                      alt=""
                    />
                  ) : undefined
                }
              >
                {tab.title}
              </PanelDockTab>
            </div>
          ))}
        </div>
        <PanelDockToolbar>
          {region === "right" && panels.layout.regions.bottom && (
            <PanelDockAction
              aria-label={zh ? "切换底部面板" : "Toggle bottom panel"}
              onClick={() => panels.toggleRegion("bottom")}
            >
              <PanelBottom size={16} />
            </PanelDockAction>
          )}
          {region === "bottom" && (
            <PanelDockAction
              aria-label={zh ? "切换右侧面板" : "Toggle right panel"}
              onClick={() => panels.toggleRegion("right")}
            >
              <PanelRight size={16} />
            </PanelDockAction>
          )}
          <PanelDockAction
            aria-label={
              expanded
                ? zh
                  ? region === "right"
                    ? "还原侧栏"
                    : "还原底部面板"
                  : "Restore panel"
                : zh
                  ? region === "right"
                    ? "展开侧栏"
                    : "展开底部面板"
                  : "Expand panel"
            }
            onClick={onExpand}
          >
            {expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </PanelDockAction>
          <PanelDockAction
            aria-label={zh ? "收起面板" : "Hide panel"}
            onClick={() => panels.toggleRegion(region)}
          >
            {region === "right" ? (
              <PanelRight size={16} />
            ) : (
              <PanelBottom size={16} />
            )}
          </PanelDockAction>
        </PanelDockToolbar>
      </PanelDockHeader>
      {!active && (
        <PanelDockLauncher className="panel-launcher">
          {available.map((item) => {
            const label = localizeMetadata(item.launcher!, i18n.language);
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
                icon={
                  item.launcher!.image ? (
                    <img
                      src={item.launcher!.image}
                      width={32}
                      height={32}
                      alt=""
                    />
                  ) : (
                    <Icon size={17} />
                  )
                }
                title={label.title}
                {...(label.description
                  ? { description: label.description }
                  : {})}
              />
            );
          })}
        </PanelDockLauncher>
      )}
      {tabs.map((tab) => (
        <PanelDockContent
          key={tab.key}
          className="panel-content"
          active={tab.key === active}
          data-panel-target={tab.key}
        />
      ))}
      <PopoverMorph
        open={!!menu}
        onOpenChange={() => setMenu(null)}
        anchor={menu ? { x: menu.x, y: menu.y } : null}
      >
        <MenuPanel label={zh ? "标签操作" : "Tab actions"}>
          <MenuAction
            icon={<X size={15} />}
            onSelect={() => {
              if (menu) panels.close(menu.key);
              setMenu(null);
            }}
          >
            {zh ? "关闭标签" : "Close tab"}
          </MenuAction>
          <MenuAction
            disabled={!menu || keys.indexOf(menu.key) === 0}
            onSelect={() => {
              if (menu) panels.closeSide(menu.key, "left");
              setMenu(null);
            }}
          >
            {zh ? "关闭左侧标签" : "Close tabs to the left"}
          </MenuAction>
          <MenuAction
            disabled={!menu || keys.indexOf(menu.key) === keys.length - 1}
            onSelect={() => {
              if (menu) panels.closeSide(menu.key, "right");
              setMenu(null);
            }}
          >
            {zh ? "关闭右侧标签" : "Close tabs to the right"}
          </MenuAction>
          <MenuAction
            icon={
              otherRegion === "bottom" ? (
                <PanelBottom size={15} />
              ) : (
                <PanelRight size={15} />
              )
            }
            onSelect={() => {
              if (menu) panels.moveToRegion(menu.key, otherRegion);
              setMenu(null);
            }}
          >
            {zh
              ? `移至${otherRegion === "bottom" ? "底部" : "右侧"}面板`
              : `Move to ${otherRegion} panel`}
          </MenuAction>
          <MenuAction
            icon={<Columns2 size={15} />}
            onSelect={() => {
              if (menu) panels.split(menu.key, "horizontal");
              setMenu(null);
            }}
          >
            {zh ? "向右拆分" : "Split right"}
          </MenuAction>
          <MenuAction
            icon={<Rows2 size={15} />}
            onSelect={() => {
              if (menu) panels.split(menu.key, "vertical");
              setMenu(null);
            }}
          >
            {zh ? "向下拆分" : "Split down"}
          </MenuAction>
        </MenuPanel>
      </PopoverMorph>
    </PanelDockSurface>
  );
}

function DockTreeView({
  node,
  region,
  expanded,
  onExpand,
}: {
  node: DockNode;
  region: DockRegion;
  expanded: boolean;
  onExpand: () => void;
}) {
  const panels = usePanels();
  if (node.kind === "pane")
    return (
      <Pane
        id={node.id}
        region={region}
        expanded={expanded}
        onExpand={onExpand}
      />
    );
  const horizontal = node.axis === "horizontal";
  return (
    <div className="panel-split" data-axis={node.axis}>
      <div
        className="panel-split-child"
        style={{ flexBasis: `${node.ratio * 100}%` }}
      >
        <DockTreeView
          node={node.first}
          region={region}
          expanded={expanded}
          onExpand={onExpand}
        />
      </div>
      <div
        className="panel-split-handle"
        role="separator"
        tabIndex={0}
        aria-label={horizontal ? "调整左右面板" : "调整上下面板"}
        aria-orientation={horizontal ? "vertical" : "horizontal"}
        aria-valuenow={Math.round(node.ratio * 100)}
        onKeyDown={(event) => {
          const direction = horizontal
            ? event.key === "ArrowLeft"
              ? -0.05
              : event.key === "ArrowRight"
                ? 0.05
                : 0
            : event.key === "ArrowUp"
              ? -0.05
              : event.key === "ArrowDown"
                ? 0.05
                : 0;
          if (direction) {
            event.preventDefault();
            panels.resizeSplit(node.id, node.ratio + direction);
          }
        }}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          const container = event.currentTarget.parentElement!;
          const rect = container.getBoundingClientRect();
          let ratio = node.ratio;
          container.setAttribute("data-dragging", "true");
          const update = (move: PointerEvent) => {
            ratio = Math.max(
              0.2,
              Math.min(
                0.8,
                horizontal
                  ? (move.clientX - rect.left) / rect.width
                  : (move.clientY - rect.top) / rect.height,
              ),
            );
            container.style.setProperty("--split-guide", `${ratio * 100}%`);
          };
          update(event.nativeEvent);
          const done = () => {
            panels.resizeSplit(node.id, ratio);
            container.removeAttribute("data-dragging");
            container.style.removeProperty("--split-guide");
            window.removeEventListener("pointermove", update);
            window.removeEventListener("pointerup", done);
            window.removeEventListener("pointercancel", done);
            window.removeEventListener("blur", done);
          };
          window.addEventListener("pointermove", update);
          window.addEventListener("pointerup", done, { once: true });
          window.addEventListener("pointercancel", done, { once: true });
          window.addEventListener("blur", done, { once: true });
        }}
      >
        <Grip size={12} />
      </div>
      <div
        className="panel-split-child"
        style={{ flexBasis: `${(1 - node.ratio) * 100}%` }}
      >
        <DockTreeView
          node={node.second}
          region={region}
          expanded={expanded}
          onExpand={onExpand}
        />
      </div>
    </div>
  );
}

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
