"use client";
import { useRef, type ReactNode, type DragEvent } from "react";
import {
  ArrowDownUp,
  ChevronDown,
  Folder,
  LayoutGrid,
  List,
} from "lucide-react";
import { Button } from "./primitives.js";
import { Checkbox } from "./collection-workspace.js";
import { Menu, type MenuItem } from "./menu.js";
import { Tooltip } from "./tooltip.js";
import { LibraryFolderArt } from "./library-browser.js";
import { FileTypeIcon } from "./file-icon.js";

export interface LibraryFileItem {
  id: string;
  kind: "folder" | "document";
  name: string;
  count?: number;
  updated?: ReactNode;
  source?: ReactNode;
  size?: ReactNode;
  status?: ReactNode;
  icon?: ReactNode;
}
export type LibraryFileView = "list" | "grid";
export type LibraryFileSort = "name" | "updated" | "size";
export interface LibraryFileBrowserProps {
  /** Caller orders folders first and applies the chosen sort. IDs must be unique. */
  items: readonly LibraryFileItem[];
  view: LibraryFileView;
  onViewChange(view: LibraryFileView): void;
  selectedIds: ReadonlySet<string>;
  onSelectionChange(ids: Set<string>): void;
  onOpen(id: string): void;
  disabled?: boolean;
  toolbar?: ReactNode;
  selectionActions?: ReactNode;
  empty?: ReactNode;
  label?: string;
  actions?: (item: LibraryFileItem) => readonly MenuItem[];
  onDragStart?: (id: string, event: DragEvent) => void;
  onDragOver?: (id: string, event: DragEvent) => void;
  onDrop?: (id: string, event: DragEvent) => void;
  sortBy?: LibraryFileSort;
  descending?: boolean;
  onSort?: (key: LibraryFileSort) => void;
}

/** A desktop file browser. Single click selects; double click and Enter open. */
export function LibraryFileBrowser({
  items,
  view,
  onViewChange,
  selectedIds,
  onSelectionChange,
  onOpen,
  disabled,
  toolbar,
  selectionActions,
  empty,
  label = "文件列表",
  actions,
  onDragStart,
  onDragOver,
  onDrop,
  sortBy,
  descending,
  onSort,
}: LibraryFileBrowserProps) {
  const root = useRef<HTMLDivElement>(null);
  const anchor = useRef<string | undefined>(undefined);
  const selected = items.filter((item) => selectedIds.has(item.id));
  const choose = (id: string, additive = false, range = false) => {
    if (disabled) return;
    const next = additive ? new Set(selectedIds) : new Set<string>();
    if (
      range &&
      anchor.current &&
      items.some((item) => item.id === anchor.current)
    ) {
      const from = items.findIndex((item) => item.id === anchor.current);
      const to = items.findIndex((item) => item.id === id);
      for (const item of items.slice(
        Math.min(from, to),
        Math.max(from, to) + 1,
      ))
        next.add(item.id);
    } else {
      if (additive && next.has(id)) next.delete(id);
      else next.add(id);
      anchor.current = id;
    }
    onSelectionChange(next);
  };
  const focus = (index: number) =>
    root.current
      ?.querySelectorAll<HTMLElement>("[data-file-id]")
      [index]?.focus();
  const all = items.length > 0 && selected.length === items.length;
  const heading = (key: LibraryFileSort, text: string) => (
    <span
      role="columnheader"
      aria-sort={
        sortBy === key ? (descending ? "descending" : "ascending") : undefined
      }
    >
      <Button
        variant="quiet"
        size="small"
        disabled={disabled || !onSort}
        onClick={() => onSort?.(key)}
      >
        {text}
        {sortBy === key && (
          <ChevronDown
            size={12}
            style={{ transform: descending ? undefined : "rotate(180deg)" }}
          />
        )}
      </Button>
    </span>
  );
  return (
    <div className="mu-library-file-browser" data-view={view}>
      <div className="mu-library-file-toolbar">
        <Checkbox
          label="选择全部文件"
          checked={all}
          indeterminate={selected.length > 0 && !all}
          disabled={disabled || !items.length}
          onCheckedChange={(checked) =>
            onSelectionChange(
              new Set(checked ? items.map((item) => item.id) : []),
            )
          }
        />
        <span className="mu-library-file-summary" role="status">
          {selected.length
            ? `已选择 ${selected.length} 项`
            : `${items.length} 项`}
        </span>
        {selected.length > 0 && selectionActions}
        <div className="mu-library-file-tools">{toolbar}</div>
        {onSort && (
          <Menu
            label="排序方式"
            className="mu-library-file-sort"
            triggerContent={
              <Tooltip content="排序方式">
                <span>
                  <ArrowDownUp size={14} />
                </span>
              </Tooltip>
            }
            items={[
              ...(["name", "updated", "size"] as const).map((key) => ({
                label: { name: "名称", updated: "修改时间", size: "大小" }[key],
                checked: sortBy === key,
                disabled,
                onSelect: () => onSort(key),
              })),
              {
                label: descending ? "改为升序" : "改为降序",
                separatorBefore: true,
                disabled,
                onSelect: () => {
                  if (sortBy) onSort(sortBy);
                },
              },
            ]}
          />
        )}
        <div
          className="mu-library-file-views"
          role="group"
          aria-label="显示方式"
        >
          {(["list", "grid"] as const).map((mode) => (
            <Tooltip
              key={mode}
              content={mode === "list" ? "列表视图" : "网格视图"}
            >
              <Button
                variant="quiet"
                size="icon"
                aria-label={mode === "list" ? "列表视图" : "网格视图"}
                aria-pressed={view === mode}
                onClick={() => onViewChange(mode)}
              >
                {mode === "list" ? (
                  <List size={15} />
                ) : (
                  <LayoutGrid size={15} />
                )}
              </Button>
            </Tooltip>
          ))}
        </div>
      </div>
      {!items.length ? (
        <div className="mu-library-file-empty">{empty}</div>
      ) : (
        <div
          ref={root}
          role="grid"
          aria-label={label}
          aria-multiselectable="true"
          className="mu-library-file-items"
          onClick={(event) => {
            if (event.target === event.currentTarget && !disabled)
              onSelectionChange(new Set());
          }}
          onKeyDown={(event) => {
            if (disabled) return;
            const target = event.target as HTMLElement;
            if (target.closest("input,.mu-menu-trigger")) return;
            if (
              (event.ctrlKey || event.metaKey) &&
              event.key.toLowerCase() === "a"
            ) {
              event.preventDefault();
              onSelectionChange(new Set(items.map((item) => item.id)));
            }
            if (event.key === "Escape") onSelectionChange(new Set());
          }}
        >
          {view === "list" && (
            <div role="row" className="mu-library-file-heading">
              <span role="columnheader" aria-label="选择" />
              {heading("name", "名称")}
              <span role="columnheader">来源</span>
              {heading("updated", "修改时间")}
              {heading("size", "大小")}
              <span role="columnheader" aria-label="操作" />
            </div>
          )}
          {items.map((item, index) => {
            const isSelected = selectedIds.has(item.id);
            const entry = (
              <div
                role="row"
                tabIndex={disabled ? -1 : 0}
                data-file-id={item.id}
                data-kind={item.kind}
                aria-label={item.name}
                aria-selected={isSelected}
                aria-disabled={disabled || undefined}
                className="mu-library-file-entry"
                draggable={!disabled && !!onDragStart}
                onDragStart={(event) => onDragStart?.(item.id, event)}
                onDragOver={(event) => {
                  if (!disabled && item.kind === "folder" && onDragOver) {
                    onDragOver(item.id, event);
                    if (event.defaultPrevented)
                      event.currentTarget.dataset.dropTarget = "true";
                  }
                }}
                onDragLeave={(event) => {
                  if (
                    !event.currentTarget.contains(
                      event.relatedTarget as Node | null,
                    )
                  )
                    delete event.currentTarget.dataset.dropTarget;
                }}
                onDrop={(event) => {
                  delete event.currentTarget.dataset.dropTarget;
                  if (!disabled && item.kind === "folder")
                    onDrop?.(item.id, event);
                }}
                onClick={(event) => {
                  choose(
                    item.id,
                    event.ctrlKey || event.metaKey,
                    event.shiftKey,
                  );
                  event.currentTarget.focus();
                }}
                onDoubleClick={() => {
                  if (!disabled) onOpen(item.id);
                }}
                onContextMenu={() => {
                  if (!disabled && !isSelected) choose(item.id);
                }}
                onKeyDown={(event) => {
                  if (
                    disabled ||
                    (event.target as Element).closest("input,.mu-menu-trigger")
                  )
                    return;
                  if (event.key === "Enter") {
                    event.preventDefault();
                    onOpen(item.id);
                  }
                  if (event.key === " ") {
                    event.preventDefault();
                    choose(item.id, true, event.shiftKey);
                  }
                  if (
                    [
                      "ArrowUp",
                      "ArrowDown",
                      "ArrowLeft",
                      "ArrowRight",
                      "Home",
                      "End",
                    ].includes(event.key)
                  ) {
                    event.preventDefault();
                    const rows = Array.from(
                      root.current?.querySelectorAll<HTMLElement>(
                        "[data-file-id]",
                      ) ?? [],
                    );
                    const columns =
                      view === "grid"
                        ? rows.filter(
                            (row) =>
                              row.getBoundingClientRect().top ===
                              rows[0]?.getBoundingClientRect().top,
                          ).length || 1
                        : 1;
                    const step =
                      event.key === "ArrowUp"
                        ? -columns
                        : event.key === "ArrowDown"
                          ? columns
                          : event.key === "ArrowLeft"
                            ? -1
                            : 1;
                    const next =
                      event.key === "Home"
                        ? 0
                        : event.key === "End"
                          ? items.length - 1
                          : Math.max(
                              0,
                              Math.min(items.length - 1, index + step),
                            );
                    focus(next);
                    choose(
                      items[next]!.id,
                      event.ctrlKey || event.metaKey,
                      event.shiftKey,
                    );
                  }
                }}
              >
                <span
                  role="gridcell"
                  className="mu-library-file-check"
                  onClick={(event) => event.stopPropagation()}
                  onDoubleClick={(event) => event.stopPropagation()}
                >
                  <Checkbox
                    label={`选择 ${item.name}`}
                    checked={isSelected}
                    disabled={disabled}
                    onCheckedChange={() => choose(item.id, true)}
                  />
                </span>
                <span role="gridcell" className="mu-library-file-name">
                  <span className="mu-library-file-art" aria-hidden="true">
                    {item.kind === "folder" ? (
                      view === "grid" ? (
                        <LibraryFolderArt count={item.count} />
                      ) : (
                        <Folder size={18} strokeWidth={1.4} />
                      )
                    ) : (
                      (item.icon ?? <FileTypeIcon path={item.name} />)
                    )}
                  </span>
                  <span className="mu-library-file-title">{item.name}</span>
                  {item.status && (
                    <span className="mu-library-file-status">
                      {item.status}
                    </span>
                  )}
                </span>
                <span role="gridcell" className="mu-library-file-source">
                  {item.kind === "folder"
                    ? `${item.count ?? 0} 个文件`
                    : item.source}
                </span>
                <span role="gridcell" className="mu-library-file-updated">
                  {item.updated}
                </span>
                <span role="gridcell" className="mu-library-file-size">
                  {item.kind === "folder" ? "" : item.size}
                </span>
                <span role="gridcell" className="mu-library-file-actions" />
              </div>
            );
            return actions ? (
              <Menu
                key={item.id}
                className="mu-library-file-menu"
                label={`${item.name} 的操作`}
                items={actions(item)}
              >
                {entry}
              </Menu>
            ) : (
              <div key={item.id}>{entry}</div>
            );
          })}
        </div>
      )}
    </div>
  );
}
