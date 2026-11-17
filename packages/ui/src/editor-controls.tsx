"use client";
import { useEffect, useRef, type ReactNode, type DragEvent } from "react";
import { GripVertical, Plus } from "./icons.js";
import { Button } from "./primitives.js";
import { Menu, MenuSurface, type MenuItem } from "./menu.js";
import { Tooltip } from "./tooltip.js";
import { useLabel } from "./provider.js";

export interface EditorCommandItem {
  id: string;
  label: string;
  description?: string | undefined;
  group?: string | undefined;
  icon?: ReactNode;
}
/** Selection and keyboard routing stay with the editor so IME and cursor state are retained. */
export function EditorCommandMenu({
  items,
  selectedIndex,
  onSelect,
  loading = false,
}: {
  items: readonly EditorCommandItem[];
  selectedIndex?: number | undefined;
  onSelect(index: number): void;
  loading?: boolean;
}) {
  const t = useLabel();
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    root.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex]);
  return (
    <MenuSurface className="yomni-editor-commands">
      <div
        ref={root}
        role="listbox"
        aria-label={t("插入内容", "Insert content")}
        onMouseDown={(event) => event.preventDefault()}
      >
        {!items.length && (
          <div className="yomni-editor-command-empty" role="status">
            {loading
              ? t("正在查找…", "Searching…")
              : t("没有匹配的内容", "No matching blocks")}
          </div>
        )}
        {items.map((item, index) => (
          <div key={item.id}>
            {item.group && item.group !== items[index - 1]?.group && (
              <div className="yomni-editor-command-group">{item.group}</div>
            )}
            <Button
              variant="quiet"
              role="option"
              aria-selected={index === selectedIndex}
              className="yomni-editor-command"
              onClick={() => onSelect(index)}
            >
              <span className="yomni-editor-command-icon" aria-hidden="true">
                {item.icon}
              </span>
              <span>
                <strong>{item.label}</strong>
                {item.description && <small>{item.description}</small>}
              </span>
            </Button>
          </div>
        ))}
      </div>
    </MenuSurface>
  );
}

export function EditorToolbar({
  children,
  label,
}: {
  children: ReactNode;
  label?: string;
}) {
  const t = useLabel();
  return (
    <div
      role="toolbar"
      aria-label={label ?? t("文字格式", "Text formatting")}
      className="yomni-editor-toolbar"
      onMouseDown={(event) => {
        if ((event.target as Element).closest("button")) event.preventDefault();
      }}
    >
      {children}
    </div>
  );
}
export function EditorToolButton({
  label,
  icon,
  active,
  disabled,
  onClick,
}: {
  label: string;
  icon: ReactNode;
  active?: boolean;
  disabled?: boolean;
  onClick(): void;
}) {
  return (
    <Tooltip content={label}>
      <Button
        variant="quiet"
        size="icon"
        className="yomni-editor-tool"
        aria-label={label}
        aria-pressed={active}
        disabled={disabled}
        onClick={onClick}
      >
        {icon}
      </Button>
    </Tooltip>
  );
}

export function EditorBlockActions({
  actions,
  onInsert,
  onDragStart,
  onDragEnd,
  onOpenChange,
}: {
  actions: readonly MenuItem[];
  onInsert(): void;
  onDragStart(event: DragEvent): void;
  onDragEnd(event: DragEvent): void;
  onOpenChange(open: boolean): void;
}) {
  const t = useLabel();
  return (
    <div
      className="yomni-editor-block-actions"
      role="group"
      aria-label={t("块操作", "Block actions")}
    >
      <Tooltip content={t("在下方插入内容", "Insert below")}>
        <Button
          variant="quiet"
          size="icon"
          aria-label={t("在下方插入内容", "Insert below")}
          onMouseDown={(event) => event.preventDefault()}
          onClick={onInsert}
        >
          <Plus size={15} />
        </Button>
      </Tooltip>
      <Menu
        className="yomni-editor-block-menu"
        label={t("块菜单", "Block menu")}
        items={actions}
        onOpenChange={onOpenChange}
        triggerContent={
          <Tooltip
            content={t(
              "拖动排序，点击打开块菜单",
              "Drag to reorder, click for block actions",
            )}
          >
            <span
              className="yomni-editor-grip"
              draggable
              onDragStart={onDragStart}
              onDragEnd={onDragEnd}
            >
              <GripVertical size={16} />
            </span>
          </Tooltip>
        }
      />
    </div>
  );
}

export interface EditorOutlineItem {
  id: string;
  label: string;
  level: number;
}
export function EditorOutline({
  items,
  activeId,
  onNavigate,
}: {
  items: readonly EditorOutlineItem[];
  activeId?: string;
  onNavigate(id: string): void;
}) {
  const t = useLabel();
  return (
    <nav
      className="yomni-editor-outline"
      aria-label={t("文档目录", "Document outline")}
    >
      <strong>{t("目录", "Outline")}</strong>
      {items.length ? (
        items.map((item) => (
          <Tooltip key={item.id} content={item.label}>
            <Button
              variant="quiet"
              aria-current={item.id === activeId ? "location" : undefined}
              style={{ paddingLeft: 8 + (item.level - 1) * 12 }}
              onClick={() => onNavigate(item.id)}
            >
              {item.label}
            </Button>
          </Tooltip>
        ))
      ) : (
        <p>{t("添加标题后显示目录", "Add headings to show an outline")}</p>
      )}
    </nav>
  );
}
