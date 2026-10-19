import { useTabReorder } from "./use-tab-reorder";
import { showPanelMenu } from "./panel-menu";
import { localizeMetadata } from "@modera/contracts";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Box,
  File,
  Globe,
  Maximize2,
  Minimize2,
  PanelBottom,
  PanelRight,
  Plus,
  Terminal,
} from "@modera/ui/icons";
import {
  ActionTile,
  PanelDockAction,
  PanelDockContent,
  PanelDockHeader,
  PanelDockLauncher,
  PanelDockSurface,
  PanelDockTab,
  PanelDockToolbar,
  Tooltip,
} from "@modera/ui";
import { usePanels } from "./PanelProvider";
import { PanelTabIcon } from "./PanelTabIcon";
import {
  topRightPane,
  visibleExpandedPane,
  regionForPane,
  type DockRegion,
} from "./dock-layout";
import { usePluginUi } from "../plugin-ui/PluginUiProvider";

export function Pane({
  id,
  region,
  expanded,
  onExpand,
  compactHeader = false,
}: {
  id: string;
  region: DockRegion;
  expanded: boolean;
  onExpand: () => void;
  compactHeader?: boolean;
}) {
  const panels = usePanels();
  const { descriptors, catalogError, refreshCatalog } = usePluginUi();
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const keys = panels.layout.paneTabs[id] ?? [];
  const tabs = keys.flatMap((key) => {
    const tab = panels.tabs.find((item) => item.key === key);
    return tab ? [tab] : [];
  });
  const active = panels.layout.activeTabs[id] ?? "";
  const expandedPane = visibleExpandedPane(panels.layout);
  const controlsPane =
    expandedPane ??
    topRightPane(
      panels.layout.visible.right
        ? panels.layout.regions.right
        : panels.layout.regions.bottom,
    );
  const showLayoutControls = controlsPane === id;
  const drag = useTabReorder(panels.workspaceKey, keys, panels.reorder);
  const [newOpen, setNewOpen] = useState(false);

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
      data-region={region}
      data-compact-header={compactHeader || undefined}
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
            aria-label={zh ? "新建面板" : "New panel"}
            aria-haspopup="menu"
            aria-expanded={newOpen}
            onClick={async (event) => {
              panels.focusPane(id);
              const anchor = event.currentTarget;
              const bounds = anchor.getBoundingClientRect();
              setNewOpen(true);
              try {
                const selected = await showPanelMenu({
                  x: bounds.left,
                  y: bounds.bottom + 6,
                  items: available.map((item) => ({
                    id: item.id,
                    icon: item.launcher!.icon ?? "box",
                    label: localizeMetadata(item.launcher!, i18n.language)
                      .title,
                  })),
                });
                const item = available.find((item) => item.id === selected);
                if (item)
                  launch(
                    item.id,
                    localizeMetadata(item.launcher!, i18n.language).title,
                  );
              } finally {
                setNewOpen(false);
              }
            }}
          >
            <Plus size={16} />
          </PanelDockAction>
        </div>
        <div className="panel-tab-strip">
          {tabs.map((tab) => (
            <div
              key={tab.key}
              className="panel-tab"
              draggable
              data-dragging={drag.dragging === tab.key || undefined}
              data-drop-edge={
                drag.target?.key === tab.key && drag.dragging !== tab.key
                  ? drag.target.edge
                  : undefined
              }
              onDragStart={(event) => drag.start(event, tab.key)}
              onDragOver={(event) => drag.over(event, tab.key)}
              onDrop={(event) => drag.drop(event, tab.key)}
              onDragEnd={drag.end}
              onContextMenu={(event) => {
                event.preventDefault();
                void showPanelMenu({
                  x: event.clientX,
                  y: event.clientY,
                  items: [
                    {
                      id: "close",
                      label: zh ? "关闭标签" : "Close tab",
                    },
                    {
                      id: "left",
                      label: zh ? "关闭左侧标签" : "Close tabs to the left",
                      disabled: keys.indexOf(tab.key) === 0,
                    },
                    {
                      id: "right",
                      label: zh ? "关闭右侧标签" : "Close tabs to the right",
                      disabled: keys.indexOf(tab.key) === keys.length - 1,
                    },
                    {
                      id: "move",
                      label: zh
                        ? `移至${otherRegion === "bottom" ? "底部" : "右侧"}面板`
                        : `Move to ${otherRegion} panel`,
                    },
                    {
                      id: "horizontal",
                      label: zh ? "向右拆分" : "Split right",
                    },
                    {
                      id: "vertical",
                      label: zh ? "向下拆分" : "Split down",
                    },
                  ],
                }).then((action) => {
                  if (action === "close") panels.close(tab.key);
                  else if (action === "left" || action === "right")
                    panels.closeSide(tab.key, action);
                  else if (action === "move")
                    panels.moveToRegion(tab.key, otherRegion);
                  else if (action === "horizontal" || action === "vertical")
                    panels.split(tab.key, action);
                });
              }}
            >
              <PanelDockTab
                active={tab.key === active}
                title={
                  tab.contentTitle ||
                  (descriptors.find((item) => item.id === tab.id)?.launcher
                    ? localizeMetadata(
                        descriptors.find((item) => item.id === tab.id)!
                          .launcher!,
                        i18n.language,
                      ).title
                    : tab.title)
                }
                onSelect={() => panels.select(tab.key)}
                onClose={() => panels.close(tab.key)}
                closeLabel={zh ? "关闭标签" : "Close tab"}
                icon={
                  <PanelTabIcon
                    tab={tab}
                    launcher={
                      descriptors.find((item) => item.id === tab.id)?.launcher
                    }
                  />
                }
              >
                {tab.dirty ? "• " : ""}
                {tab.contentTitle ||
                  (descriptors.find((item) => item.id === tab.id)?.launcher
                    ? localizeMetadata(
                        descriptors.find((item) => item.id === tab.id)!
                          .launcher!,
                        i18n.language,
                      ).title
                    : tab.title)}
              </PanelDockTab>
            </div>
          ))}
        </div>
        <PanelDockToolbar>
          <PanelDockAction
            className="panel-expand-action"
            disabled={!tabs.some((tab) => tab.key === active)}
            aria-label={
              expanded
                ? zh
                  ? "还原面板组"
                  : "Restore panel group"
                : zh
                  ? "全屏面板组"
                  : "Maximize panel group"
            }
            onClick={onExpand}
          >
            {expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </PanelDockAction>
          {showLayoutControls && (
            <Tooltip
              content={zh ? "切换底栏" : "Toggle terminal drawer"}
              side="left"
            >
              <PanelDockAction
                aria-label={zh ? "切换底栏" : "Toggle terminal drawer"}
                aria-pressed={
                  panels.layout.visible.bottom &&
                  panels.layout.expandedRegion !== "right" &&
                  (!expandedPane ||
                    regionForPane(panels.layout, expandedPane) === "bottom")
                }
                onClick={() =>
                  window.dispatchEvent(new Event("modera:toggle-bottom-panel"))
                }
              >
                <PanelBottom size={16} />
              </PanelDockAction>
            </Tooltip>
          )}
          {showLayoutControls && (
            <PanelDockAction
              aria-label={zh ? "切换侧栏" : "Toggle sidebar panel"}
              onClick={() => {
                panels.geometry({ expandedPane: null, expandedRegion: null });
                panels.toggleRegion("right");
              }}
            >
              <PanelRight size={16} />
            </PanelDockAction>
          )}
        </PanelDockToolbar>
      </PanelDockHeader>
      {catalogError && (
        <div role="status" className="panel-catalog-error">
          <span>
            {zh ? "插件入口暂时加载失败" : "Plugin entries could not load"}
          </span>
          <button type="button" onClick={refreshCatalog}>
            {zh ? "重试" : "Retry"}
          </button>
        </div>
      )}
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
    </PanelDockSurface>
  );
}
