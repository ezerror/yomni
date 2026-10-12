import { localizeMetadata } from "@modera/contracts";
import { useRef, useState } from "react";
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
  Rows2,
  Columns2,
  Terminal,
  X,
} from "@modera/ui/icons";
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
  PopoverMorph,
} from "@modera/ui";
import { usePanels } from "./PanelProvider";
import { type DockRegion } from "./dock-layout";
import { usePluginUi } from "../plugin-ui/PluginUiProvider";

export function Pane({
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
            className="mu-menu-popover mu-menu-dropdown"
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
        className="mu-menu-popover mu-menu-context"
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
