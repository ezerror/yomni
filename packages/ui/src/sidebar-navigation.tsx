"use client";
import {
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type ReactNode,
} from "react";
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Layers,
  Folder,
} from "./icons.js";
import { Menu, type MenuItem } from "./menu.js";
import { SidebarNameEditor } from "./animated-sidebar.js";
import { cx, useUi } from "./provider.js";

export type SidebarNavigationZone = "top" | "bottom";
export interface SidebarNavigationSource {
  kind: "entry" | "group";
  id: string;
}
export interface SidebarNavigationDrop {
  source: SidebarNavigationSource;
  zone: SidebarNavigationZone;
  target?: SidebarNavigationSource | undefined;
  position: "before" | "after" | "inside";
}
export interface SidebarNavigationEntry {
  id: string;
  label: string;
  icon?: ReactNode;
}
export interface SidebarNavigationGroup {
  id: string;
  label: string;
  collapsed: boolean;
  items: readonly SidebarNavigationEntry[];
}
export type SidebarNavigationNode =
  | SidebarNavigationEntry
  | SidebarNavigationGroup;
const itemDrag = "application/x-yomni-navigation-entry";
const groupDrag = "application/x-yomni-navigation-group";
const isGroup = (node: SidebarNavigationNode): node is SidebarNavigationGroup =>
  "items" in node;
const sourceOf = (node: SidebarNavigationNode): SidebarNavigationSource => ({
  id: node.id,
  kind: isGroup(node) ? "group" : "entry",
});

/** Controlled desktop navigation. Owners supply contribution data and persist layout. */
export function SidebarNavigation({
  disclosure,
  zone,
  nodes,
  groups,
  activeId,
  onSelect,
  onDrop,
  onRename,
  onToggle,
  onDissolve,
  className,
}: {
  zone: SidebarNavigationZone;
  nodes: readonly SidebarNavigationNode[];
  groups: readonly (SidebarNavigationGroup & { zone: SidebarNavigationZone })[];
  disclosure?:
    | {
        expanded: boolean;
        onChange: (expanded: boolean) => void;
        limit: number;
        pinned?: readonly string[];
      }
    | undefined;
  activeId?: string | undefined;
  onSelect(id: string): void;
  onDrop(drop: SidebarNavigationDrop, newGroupName: string): string | undefined;
  onRename(id: string, name: string): void;
  onToggle(id: string): void;
  onDissolve(id: string): void;
  className?: string;
}) {
  const { locale } = useUi();
  const labels =
    locale === "en"
      ? {
          top: "Top navigation",
          bottom: "Bottom navigation",
          actions: "Actions",
          newGroup: "New group",
          rename: "Rename group",
          dissolve: "Ungroup",
          moveTop: "Move to top navigation",
          moveBottom: "Move to bottom navigation",
          moveUp: "Move up",
          moveDown: "Move down",
          moveOut: "Move out of group",
          moveInto: "Move to group",
          groupWith: "Group with",
        }
      : {
          top: "顶部导航",
          bottom: "底部导航",
          actions: "操作",
          newGroup: "新分组",
          rename: "重命名分组",
          dissolve: "解散分组",
          moveTop: "移到顶部导航",
          moveBottom: "移到底部导航",
          moveUp: "上移",
          moveDown: "下移",
          moveOut: "移出分组",
          moveInto: "移入分组",
          groupWith: "创建分组",
        };
  const root = useRef<HTMLElement>(null);
  const [over, setOver] = useState<{
    id?: string | undefined;
    position: SidebarNavigationDrop["position"];
    top: number;
  } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [editing, setEditing] = useState<{ id: string; value: string } | null>(
    null,
  );
  useEffect(() => {
    const start = (event: globalThis.DragEvent) => {
      if (
        event.dataTransfer?.types.some(
          (type) => type === itemDrag || type === groupDrag,
        )
      )
        setDragging(true);
    };
    const finish = () => {
      setOver(null);
      setDragging(false);
    };
    window.addEventListener("dragstart", start);
    window.addEventListener("dragend", finish);
    window.addEventListener("drop", finish, true);
    return () => {
      window.removeEventListener("dragstart", start);
      window.removeEventListener("dragend", finish);
      window.removeEventListener("drop", finish, true);
    };
  }, []);
  const move = (drop: SidebarNavigationDrop) => {
    const id = onDrop(drop, labels.newGroup);
    if (id) setEditing({ id, value: labels.newGroup });
  };
  const destination = (event: DragEvent<HTMLElement>) => {
    const element =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>("[data-navigation-node]")
        : null;
    const target = element && root.current?.contains(element) ? element : null;
    const rect = target?.getBoundingClientRect();
    const ratio = rect ? (event.clientY - rect.top) / rect.height : 1;
    const canGroup =
      event.dataTransfer.types.includes(itemDrag) &&
      !target?.dataset.navigationParent;
    const position =
      canGroup && ratio >= 0.25 && ratio <= 0.75
        ? "inside"
        : ratio < 0.5
          ? "before"
          : "after";
    return { target, rect, position } as const;
  };
  const dragProps = (node: SidebarNavigationNode) => ({
    draggable: true,
    onDragStart: (event: DragEvent<HTMLElement>) => {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData(
        isGroup(node) ? groupDrag : itemDrag,
        JSON.stringify(sourceOf(node)),
      );
    },
  });
  const actions = (
    node: SidebarNavigationNode,
    siblings: readonly SidebarNavigationNode[],
    parent?: SidebarNavigationGroup,
  ): MenuItem[] => {
    const source = sourceOf(node);
    const index = siblings.findIndex((item) => item.id === node.id);
    const targetZone = zone === "top" ? "bottom" : "top";
    return [
      {
        label: targetZone === "top" ? labels.moveTop : labels.moveBottom,
        onSelect: () => move({ source, zone: targetZone, position: "after" }),
      },
      {
        label: labels.moveUp,
        disabled: index <= 0,
        onSelect: () =>
          move({
            source,
            zone,
            target: sourceOf(siblings[index - 1]!),
            position: "before",
          }),
      },
      {
        label: labels.moveDown,
        disabled: index === siblings.length - 1,
        onSelect: () =>
          move({
            source,
            zone,
            target: sourceOf(siblings[index + 1]!),
            position: "after",
          }),
      },
      ...(isGroup(node)
        ? [
            {
              label: labels.rename,
              separatorBefore: true,
              onSelect: () => setEditing({ id: node.id, value: node.label }),
            },
            { label: labels.dissolve, onSelect: () => onDissolve(node.id) },
          ]
        : [
            ...(parent
              ? [
                  {
                    label: labels.moveOut,
                    onSelect: () =>
                      move({
                        source,
                        zone,
                        target: sourceOf(parent),
                        position: "after",
                      }),
                  },
                ]
              : []),
            ...(groups.some((group) => group.id !== parent?.id)
              ? [
                  {
                    label: labels.moveInto,
                    separatorBefore: true,
                    children: groups
                      .filter((group) => group.id !== parent?.id)
                      .map((group) => ({
                        label: group.label,
                        onSelect: () =>
                          move({
                            source,
                            zone: group.zone,
                            target: sourceOf(group),
                            position: "inside",
                          }),
                      })),
                  },
                ]
              : []),
            ...(!parent &&
            nodes.some((item) => !isGroup(item) && item.id !== node.id)
              ? [
                  {
                    label: labels.groupWith,
                    separatorBefore: true,
                    children: nodes
                      .filter((item) => !isGroup(item) && item.id !== node.id)
                      .map((item) => ({
                        label: item.label,
                        onSelect: () =>
                          move({
                            source,
                            zone,
                            target: sourceOf(item),
                            position: "inside",
                          }),
                      })),
                  },
                ]
              : []),
          ]),
    ];
  };
  const row = (
    node: SidebarNavigationEntry,
    siblings: readonly SidebarNavigationEntry[],
    parent?: SidebarNavigationGroup,
  ) => (
    <div
      key={node.id}
      className="yomni-sidebar-navigation-row"
      data-navigation-node={node.id}
      data-navigation-kind="entry"
      data-navigation-parent={parent?.id}
      data-drop-inside={
        (over?.id === node.id && over.position === "inside") || undefined
      }
    >
      <Menu
        size="compact"
        className="yomni-sidebar-navigation-menu"
        label={`${node.label} ${labels.actions}`}
        items={actions(node, siblings, parent)}
      >
        <button
          type="button"
          className="yomni-sidebar-navigation-button"
          data-workbench-id={node.id}
          aria-label={node.label}
          aria-current={activeId === node.id ? "page" : undefined}
          onClick={() => onSelect(node.id)}
          {...dragProps(node)}
        >
          {node.icon}
          <span>{node.label}</span>
        </button>
      </Menu>
    </div>
  );
  const keep = (node: SidebarNavigationNode, index: number) =>
    !disclosure ||
    index < disclosure.limit ||
    disclosure.pinned?.includes(node.id) ||
    node.id === activeId ||
    (isGroup(node) && node.items.some((item) => item.id === activeId));
  const extra = nodes.filter((node, index) => !keep(node, index));
  const visible =
    disclosure && !disclosure.expanded ? nodes.filter(keep) : nodes;
  return (
    <nav
      ref={root}
      aria-label={zone === "top" ? labels.top : labels.bottom}
      data-navigation-zone={zone}
      data-dragging={dragging || undefined}
      className={cx("yomni-sidebar-navigation", className)}
      onDragOver={(event) => {
        if (
          !event.dataTransfer.types.some(
            (type) => type === itemDrag || type === groupDrag,
          )
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "move";
        const { target, rect, position } = destination(event);
        const bounds = event.currentTarget.getBoundingClientRect();
        setOver({
          id: target?.dataset.navigationNode,
          position,
          top: rect
            ? (position === "before" ? rect.top : rect.bottom) -
              bounds.top +
              event.currentTarget.scrollTop
            : event.currentTarget.scrollHeight - 4,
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
        setOver(null);
        const raw =
          event.dataTransfer.getData(itemDrag) ||
          event.dataTransfer.getData(groupDrag);
        if (!raw) return;
        event.preventDefault();
        event.stopPropagation();
        setDragging(false);
        const { target, position } = destination(event);
        try {
          const source = JSON.parse(raw) as SidebarNavigationSource;
          if (
            typeof source.id !== "string" ||
            !["entry", "group"].includes(source.kind)
          )
            return;
          move({
            source,
            zone,
            position,
            target: target
              ? {
                  id: target.dataset.navigationNode!,
                  kind: target.dataset.navigationKind as "entry" | "group",
                }
              : undefined,
          });
        } catch {
          /* Ignore foreign drag payloads. */
        }
      }}
    >
      {visible.map((node) =>
        !isGroup(node) ? (
          row(node, nodes)
        ) : (
          <section
            key={node.id}
            data-navigation-group={node.id}
            className="yomni-sidebar-navigation-group"
          >
            <div
              className="yomni-sidebar-navigation-row"
              data-navigation-node={node.id}
              data-navigation-kind="group"
              data-drop-inside={
                (over?.id === node.id && over.position === "inside") ||
                undefined
              }
            >
              {editing?.id === node.id ? (
                <SidebarNameEditor
                  label={labels.rename}
                  value={editing.value}
                  onChange={(value) => setEditing({ id: node.id, value })}
                  onSubmit={() => {
                    onRename(node.id, editing.value);
                    setEditing(null);
                  }}
                  onCancel={() => setEditing(null)}
                />
              ) : (
                <Menu
                  size="compact"
                  className="yomni-sidebar-navigation-menu"
                  label={`${node.label} ${labels.actions}`}
                  items={actions(node, nodes)}
                >
                  <button
                    type="button"
                    className="yomni-sidebar-navigation-button"
                    aria-label={node.label}
                    aria-expanded={!node.collapsed}
                    data-contains-active={
                      (node.collapsed &&
                        node.items.some((item) => item.id === activeId)) ||
                      undefined
                    }
                    onClick={() => onToggle(node.id)}
                    {...dragProps(node)}
                  >
                    <Folder size={15} />
                    <span>{node.label}</span>
                    {node.collapsed ? (
                      <ChevronRight size={13} />
                    ) : (
                      <ChevronDown size={13} />
                    )}
                  </button>
                </Menu>
              )}
            </div>
            {!node.collapsed && (
              <div className="yomni-sidebar-navigation-children">
                {node.items.map((item) => row(item, node.items, node))}
              </div>
            )}
          </section>
        ),
      )}
      {disclosure && extra.length > 0 && (
        <button
          type="button"
          aria-expanded={disclosure.expanded}
          className="yomni-sidebar-navigation-button yomni-navigation-disclosure"
          onClick={() => disclosure.onChange(!disclosure.expanded)}
        >
          <Layers size={15} />
          {disclosure.expanded
            ? locale === "en"
              ? "Show fewer tools"
              : "收起工具"
            : locale === "en"
              ? "More tools"
              : "更多工具"}
          <span aria-hidden="true">
            {!disclosure.expanded &&
              extra
                .slice(0, 3)
                .map((item) => (
                  <span key={item.id}>
                    {isGroup(item) ? <Folder size={13} /> : item.icon}
                  </span>
                ))}
            {disclosure.expanded ? (
              <ChevronUp size={13} />
            ) : (
              <ChevronDown size={13} />
            )}
          </span>
        </button>
      )}
      {over && over.position !== "inside" && (
        <span
          className="yomni-sidebar-navigation-marker"
          style={{ top: Math.max(1, over.top - 1) }}
        />
      )}
    </nav>
  );
}
