"use client";
import { useEffect, useRef, type ReactNode, type DragEvent } from "react";
import { GripVertical, Plus } from "lucide-react";
import { Button } from "./primitives.js";
import { Menu, MenuSurface, type MenuItem } from "./menu.js";
import { Tooltip } from "./tooltip.js";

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
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    root.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex]);
  return (
    <MenuSurface className="mu-editor-commands">
      <div
        ref={root}
        role="listbox"
        aria-label="插入内容"
        onMouseDown={(event) => event.preventDefault()}
      >
        {!items.length && (
          <div className="mu-editor-command-empty" role="status">
            {loading ? "正在查找…" : "没有匹配的内容"}
          </div>
        )}
        {items.map((item, index) => (
          <div key={item.id}>
            {item.group && item.group !== items[index - 1]?.group && (
              <div className="mu-editor-command-group">{item.group}</div>
            )}
            <Button
              variant="quiet"
              role="option"
              aria-selected={index === selectedIndex}
              className="mu-editor-command"
              onClick={() => onSelect(index)}
            >
              <span className="mu-editor-command-icon" aria-hidden="true">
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
  label = "文字格式",
}: {
  children: ReactNode;
  label?: string;
}) {
  return (
    <div
      role="toolbar"
      aria-label={label}
      className="mu-editor-toolbar"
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
        className="mu-editor-tool"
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
  return (
    <div className="mu-editor-block-actions" role="group" aria-label="块操作">
      <Tooltip content="在下方插入内容">
        <Button
          variant="quiet"
          size="icon"
          aria-label="在下方插入内容"
          onMouseDown={(event) => event.preventDefault()}
          onClick={onInsert}
        >
          <Plus size={15} />
        </Button>
      </Tooltip>
      <Menu
        className="mu-editor-block-menu"
        label="块菜单"
        items={actions}
        onOpenChange={onOpenChange}
        triggerContent={
          <Tooltip content="拖动排序，点击打开块菜单">
            <span
              className="mu-editor-grip"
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
  return (
    <nav className="mu-editor-outline" aria-label="文档目录">
      <strong>目录</strong>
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
        <p>添加标题后显示目录</p>
      )}
    </nav>
  );
}
