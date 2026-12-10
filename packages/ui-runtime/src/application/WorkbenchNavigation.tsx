import { Menu } from "@yomni/ui/menu";
import { Tooltip } from "@yomni/ui/tooltip";
import {
  Box,
  CalendarDays,
  Clock,
  Files,
  Network,
  Waypoints,
  KanbanSquare,
  Inbox,
} from "@yomni/ui/icons";
import { localizeMetadata, type PluginUiDescriptor } from "@yomni/contracts";
import { useTranslation } from "react-i18next";
import { useState, type ReactNode } from "react";
import { SidebarDropIndicator } from "./SidebarDropIndicator";
import { sidebarDropEdge, type SidebarDropEdge } from "./sidebar-drag";
import { WORKBENCH_DRAG_TYPE } from "./workbench-placement";

export function workbenchTitle(item: PluginUiDescriptor, language: string) {
  return item.workbench
    ? localizeMetadata(item.workbench, language).title
    : item.id;
}

export interface WorkbenchNavigationItem {
  readonly id: string;
  readonly title: string;
  readonly icon?: ReactNode;
}
export function workbenchIcon(item: PluginUiDescriptor) {
  return (
    {
      box: Box,
      calendar: CalendarDays,
      clock: Clock,
      files: Files,
      network: Network,
      waypoints: Waypoints,
      kanban: KanbanSquare,
      inbox: Inbox,
    }[item.workbench?.icon ?? "box"] ?? Box
  );
}
export function WorkbenchEntry({
  item,
  entry,
  active,
  sidebar = false,
  onOpen,
  onMove,
}: {
  item?: PluginUiDescriptor | undefined;
  entry?: WorkbenchNavigationItem | undefined;
  active: string;
  sidebar?: boolean;
  onOpen(id: string): void;
  onMove?:
    | ((
        id: string,
        sidebar: boolean,
        target?: string,
        edge?: SidebarDropEdge,
      ) => void)
    | undefined;
}) {
  const { i18n } = useTranslation("core");
  const id = item?.id ?? entry?.id;
  if (!id) return null;
  const title = item ? workbenchTitle(item, i18n.language) : entry!.title;
  const Icon = item ? workbenchIcon(item) : undefined;
  const moveLabel = i18n.language.startsWith("zh")
    ? sidebar
      ? "移回左侧按钮栏"
      : "移到新对话下方"
    : sidebar
      ? "Move to activity bar"
      : "Move below new conversation";
  const button = (
    <button
      type="button"
      className={
        sidebar
          ? "app-sidebar-new workbench-entry yomni-sidebar-navigation-button"
          : "workbench-entry"
      }
      aria-label={title}
      aria-current={active === id ? "page" : undefined}
      data-workbench-id={id}
      draggable
      onDragStart={(event) => {
        event.dataTransfer.setData(WORKBENCH_DRAG_TYPE, id);
        event.dataTransfer.effectAllowed = "move";
      }}
      onClick={() => onOpen(id)}
    >
      {Icon ? (
        <Icon size={sidebar ? 15 : 18} selected={active === id} />
      ) : (
        entry?.icon
      )}
      {sidebar && <span>{title}</span>}
    </button>
  );
  if (!onMove)
    return sidebar ? (
      button
    ) : (
      <Tooltip content={title} side="right">
        {button}
      </Tooltip>
    );
  return (
    <Menu
      className={`workbench-entry-menu${sidebar ? " workbench-entry-sidebar" : ""}`}
      label={moveLabel}
      items={[{ label: moveLabel, onSelect: () => onMove(id, !sidebar) }]}
    >
      {sidebar ? (
        button
      ) : (
        <Tooltip content={title} side="right">
          {button}
        </Tooltip>
      )}
    </Menu>
  );
}

export function WorkbenchDropZone({
  sidebar,
  onMove,
  children,
  className = "",
}: {
  sidebar: boolean;
  onMove(
    id: string,
    sidebar: boolean,
    target?: string,
    edge?: SidebarDropEdge,
  ): void;
  children?: ReactNode;
  className?: string;
}) {
  const [over, setOver] = useState<{
    top: number;
    target?: string | undefined;
    edge: SidebarDropEdge;
  } | null>(null);
  return (
    <div
      className={`${className} workbench-drop-zone${over ? " workbench-drop-over" : ""}`}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes(WORKBENCH_DRAG_TYPE)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        const element =
          event.target instanceof Element
            ? event.target.closest<HTMLElement>("[data-workbench-id]")
            : null;
        const zoneRect = event.currentTarget.getBoundingClientRect();
        const target =
          element && event.currentTarget.contains(element) ? element : null;
        const rect = target?.getBoundingClientRect();
        const edge = rect ? sidebarDropEdge(event.clientY, rect) : "after";
        setOver({
          target: target?.dataset.workbenchId,
          edge,
          top: rect
            ? (edge === "before" ? rect.top : rect.bottom) -
              zoneRect.top +
              event.currentTarget.scrollTop
            : event.currentTarget.scrollHeight,
        });
      }}
      onDragLeave={(event) => {
        if (
          !(event.relatedTarget instanceof Node) ||
          !event.currentTarget.contains(event.relatedTarget)
        )
          setOver(null);
      }}
      onDrop={(event) => {
        const id = event.dataTransfer.getData(WORKBENCH_DRAG_TYPE);
        setOver(null);
        if (!id) return;
        event.preventDefault();
        onMove(id, sidebar, over?.target, over?.edge);
      }}
    >
      {children}
      {sidebar && over && (
        <span
          className="workbench-drop-marker"
          style={{
            top: Math.max(4, over.top - (over.edge === "after" ? 4 : 0)),
          }}
        >
          <SidebarDropIndicator edge="before" />
        </span>
      )}
    </div>
  );
}
