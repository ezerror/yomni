import { uiDescriptorSlotId } from "@yomni/contracts";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { useTabReorder } from "./use-tab-reorder";
import { showPanelMenu, showPanelTabList } from "./panel-menu";
import { localizeMetadata } from "@yomni/contracts";
import { useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, Maximize2, Minimize2, Pin, PinOff, Plus } from "@yomni/ui/icons";
import {
  PanelDockLauncherItem,
  PanelDockAction,
  PanelDockContent,
  PanelDockHeader,
  PanelDockLauncher,
  PanelDockSurface,
  PanelDockTab,
  PanelTabStrip,
  PanelDockToolbar,
} from "@yomni/ui/panel-dock";
import { Tooltip } from "@yomni/ui/tooltip";
import { usePanels, type PanelTab } from "./PanelProvider";
import { PanelTabIcon } from "./PanelTabIcon";
import { panelIcon } from "./panel-icons";
import { PanelLayoutControls } from "./PanelLayoutControls";
import {
  topRightPane,
  visibleExpandedPane,
  type DockRegion,
} from "./dock-layout";
import { usePluginBinding } from "../plugin-ui/PluginUiProvider";
import { dockPanelDrag, mainPanelDrag } from "./panel-placement";
import { usePanelDrop } from "./use-panel-drop";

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
  const { descriptors, catalogError, refreshCatalog } = usePluginBinding();
  const platform = useApplicationPlatform();
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const keys = panels.layout.paneTabs[id] ?? [];
  const tabs = keys.flatMap((key) => {
    const tab = panels.tabs.find((item) => item.key === key);
    return tab ? [tab] : [];
  });
  const selected = panels.layout.activeTabs[id] ?? "";
  const active = tabs.some((tab) => tab.key === selected) ? selected : tabs[0]?.key ?? "";
  const targets: { instance: string; tab?: PanelTab }[] =
    tabs.map(tab => ({ instance: tab.instance ?? tab.key, tab }));
  const selectedTab = tabs.find(tab => tab.key === active);
  const descriptor = descriptors.find(item => item.id === selectedTab?.id);
  // Preserve the selected outlet's position across matching workspaces.
  // Only DOM panels have a retained viewport. Never stand in for another
  // resource, an unvisited native surface or an unrelated dock pane.
  if (selectedTab?.instance && !selectedTab.frontend && descriptor?.hostRenderer &&
      !descriptor.nativeCapabilities?.length) {
    const related = panels.retained.filter(({ workspaceKey, tab }) =>
      workspaceKey !== panels.workspaceKey && tab.instance &&
      tab.key === active && !tab.frontend,
    );
    for (const { tab } of related.slice(-4)) targets.push({ instance: tab.instance! });
    // Stable sibling order keeps React from detaching a returning portal.
    if (related.length) targets.sort((a, b) =>
      a.instance < b.instance ? -1 : a.instance > b.instance ? 1 : 0);
  }
  const tabIdPrefix = useId();
  const tabId = (key: string) => `${tabIdPrefix}-${encodeURIComponent(key)}`;
  const fillsCompactWorkspace =
    region === "right" &&
    panels.layout.regions.right?.kind === "pane" &&
    panels.layout.expandedRegion === "right" &&
    !panels.canSplitRightRegion;
  const expandedPane = visibleExpandedPane(panels.layout);
  const controlsPane =
    expandedPane ??
    topRightPane(
      panels.layout.visible.right ? panels.layout.regions.right : null,
    );
  const showLayoutControls = controlsPane === id;
  const pinned = panels.pinnedSidebarTitle !== undefined;
  const pinLabel = pinned ? (zh ? "取消固定侧栏" : "Unpin sidebar") : (zh ? "固定侧栏" : "Pin sidebar");
  const drag = useTabReorder(panels.workspaceKey, keys, panels.reorder);
  const returnDrop = usePanelDrop(mainPanelDrag, region === "right", panels.returnMainPanel);
  const [newOpen, setNewOpen] = useState(false);
  const tabListOwner = useMemo(
    () => crypto.randomUUID(),
    [panels.workspaceKey, id],
  );
  useEffect(
    () => () => {
      void platform.panelMenu.dismiss(tabListOwner);
    },
    [tabListOwner],
  );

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
    (item) => uiDescriptorSlotId(item) === "yomni.app-conversations.panels" && item.launcher,
  );
  const standalone = (item: (typeof available)[number]) => item.requiredPermissions?.includes("yomni.desktop.windows") ?? false;
  const entries=region==="right"?[...available.filter(standalone), ...available.filter(item=>!standalone(item))]:available;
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
      <PanelDockHeader {...returnDrop}>
        <PanelTabStrip
          trailingAction={
            <div className="panel-new">
              <PanelDockAction
                aria-label={zh ? "新建面板" : "New panel"}
                aria-haspopup="menu"
                aria-expanded={newOpen}
                onClick={async (event) => {
                  panels.focusPane(id);
                  const lastTab = tabs.at(-1);
                  const repeat =
                    event.ctrlKey && lastTab
                      ? available.find((item) => item.id === lastTab.id)
                      : undefined;
                  if (repeat) {
                    launch(
                      repeat.id,
                      localizeMetadata(repeat.launcher!, i18n.language).title,
                    );
                    return;
                  }
                  const anchor = event.currentTarget;
                  const bounds = anchor.getBoundingClientRect();
                  setNewOpen(true);
                  try {
                    const selected = await showPanelMenu(
                      {
                        x: bounds.left,
                        y: bounds.bottom + 6,
                        width: 200,
                        items: available.map((item) => ({
                          id: item.id,
                          icon: item.launcher!.icon ?? "box",
                          label: localizeMetadata(item.launcher!, i18n.language)
                            .title,
                        })),
                      },
                      platform,
                    );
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
          }
          activeId={active}
          listLabel={zh ? "搜索标签页" : "Search tabs"}
          onOpenList={async (anchor) => {
            const bounds = anchor.getBoundingClientRect();
            const snapshot = [...tabs];
            const selected = await showPanelTabList(
              {
                x: bounds.left,
                y: bounds.bottom + 4,
                width: 300,
                tabList: {
                  activeId: String(
                    snapshot.findIndex((tab) => tab.key === active),
                  ),
                  searchLabel: zh ? "搜索标签页" : "Search tabs",
                  emptyLabel: zh ? "没有匹配的标签页" : "No matching tabs",
                  closeLabel: zh ? "关闭标签" : "Close tab",
                },
                items: snapshot.map((tab, index) => {
                  const launcher = descriptors.find(
                    (item) => item.id === tab.id,
                  )?.launcher;
                  const image = tab.icon || launcher?.image;
                  return {
                    id: String(index),
                    label:
                      `${tab.dirty ? "• " : ""}${tab.contentTitle || (launcher ? localizeMetadata(launcher, i18n.language).title : tab.title)}`.slice(
                        0,
                        2048,
                      ),
                    icon: launcher?.icon ?? "box",
                    ...(image && /^(https?:\/\/|data:image\/)/i.test(image)
                      ? { image }
                      : {}),
                    controls: {
                      value: "",
                      buttons: [
                        {
                          id: `close-${index}`,
                          label: zh ? "关闭标签" : "Close tab",
                        },
                      ],
                    },
                  };
                }),
              },
              (index) => {
                const tab = snapshot[index];
                if (tab) panels.close(tab.key);
              },
              tabListOwner,
              platform,
            );
            const tab =
              selected === null ? undefined : snapshot[Number(selected)];
            if (tab) panels.select(tab.key);
          }}
        >
          {tabs.map((tab) => (
            <div
              key={tab.key}
              className="panel-tab"
              data-panel-tab-id={tab.key}
              draggable
              data-dragging={drag.dragging === tab.key || undefined}
              data-drop-edge={
                drag.target?.key === tab.key && drag.dragging !== tab.key
                  ? drag.target.edge
                  : undefined
              }
              onDragStart={(event) => {
                drag.start(event, tab.key);
                if (tab.instance && panels.canDetachPanel(tab))
                  event.dataTransfer.setData(dockPanelDrag, tab.instance);
              }}
              onDragOver={(event) => drag.over(event, tab.key)}
              onDrop={(event) => drag.drop(event, tab.key)}
              onKeyDown={(event) => drag.onKeyDown(event, tab.key)}
              onDragEnd={drag.end}
              onContextMenu={(event) => {
                event.preventDefault();
                void showPanelMenu(
                  {
                    x: event.clientX,
                    y: event.clientY,
                    items: [
                      ...(panels.canDetachPanel(tab)
                        ? [{
                            id: "detach",
                            label: zh ? "移到主标签栏" : "Move to main tabs",
                          }]
                        : []),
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
                      { id: "close-separator", label: "", separator: true },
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
                    ],
                  },
                  platform,
                ).then((action) => {
                  if (action === "detach" && tab.instance) panels.detachPanel(tab.instance);
                  else if (action === "close") panels.close(tab.key);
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
                id={tabId(tab.key)}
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
        </PanelTabStrip>
        <PanelDockToolbar>
          {!fillsCompactWorkspace && (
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
          )}
          {showLayoutControls && region === "right" && panels.canPinSidebar && (
            <Tooltip content={pinned ? pinLabel + " · " + panels.pinnedSidebarTitle : pinLabel}>
              <PanelDockAction
                aria-label={pinLabel}
                aria-pressed={pinned}
                onClick={panels.toggleSidebarPin}
              >
                {pinned ? <PinOff size={15} /> : <Pin size={15} />}
              </PanelDockAction>
            </Tooltip>
          )}
          {showLayoutControls && <PanelLayoutControls />}
          {region === "bottom" &&
            (expandedPane === id ||
              (!expandedPane &&
                topRightPane(panels.layout.regions.bottom) === id)) && (
              <Tooltip
                content={zh ? "隐藏底部面板" : "Hide bottom panel"}
                side="top"
              >
                <PanelDockAction
                  aria-label={zh ? "隐藏底部面板" : "Hide bottom panel"}
                  onClick={() => panels.toggleRegion("bottom")}
                >
                  <ChevronDown size={16} />
                </PanelDockAction>
              </Tooltip>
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
        <PanelDockLauncher className={region==="right"?"panel-launcher yomni-quick-tools":"panel-launcher"} heading={region==="right"?(zh?"随手用":"Quick access"):(zh ? "打开面板" : "Open a panel")}>
          {entries.map((item, index) => {
            const label = localizeMetadata(item.launcher!, i18n.language);
            const Icon = panelIcon(item.launcher!.icon);
            const app=standalone(item);
            return (
              <div key={item.id} style={{display:"contents"}}>
              {region==="right" && (!index||app!==standalone(entries[index-1]!))&&<h4>{app?(zh?"小应用":"Apps"):(zh?"项目工具":"Project tools")}</h4>}
              <PanelDockLauncherItem
                data-app={app||undefined}
                onClick={() => launch(item.id, label.title)}
                icon={
                  item.launcher!.image ? (
                    <img
                      src={item.launcher!.image}
                      width={16}
                      height={16}
                      alt=""
                    />
                  ) : (
                    <Icon size={16} />
                  )
                }
                shortcut={index < 9 ? String(index + 1) : undefined}
              >
                {label.title}
              </PanelDockLauncherItem></div>
            );
          })}
        </PanelDockLauncher>
      )}
      {targets.map(({ instance, tab }) => (
        <PanelDockContent
          key={instance}
          aria-labelledby={tab ? tabId(tab.key) : undefined}
          className={tab ? "panel-content" : "panel-standby"}
          active={tab?.key === active}
          data-panel-target={tab ? instance : undefined}
          data-panel-standby={tab ? undefined : instance}
          inert={!tab}
        />
      ))}
    </PanelDockSurface>
  );
}
