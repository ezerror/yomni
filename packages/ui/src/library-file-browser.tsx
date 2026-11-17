"use client";
import { useRef, type ReactNode, type DragEvent } from "react";
import { ArrowDownUp, ChevronDown, Folder, LayoutGrid, List } from "./icons.js";
import { Button } from "./primitives.js";
import { Checkbox } from "./collection-workspace.js";
import { Menu, type MenuItem } from "./menu.js";
import { Tooltip } from "./tooltip.js";
import { LibraryFolderArt } from "./library-browser.js";
import { FileTypeIcon } from "./lazy-file-icon.js";
import { useFileMarquee } from "./file-marquee.js";
import { useLibraryText } from "./library-text.js";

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
  actions?: (
    item: LibraryFileItem,
    targets: readonly LibraryFileItem[],
  ) => readonly MenuItem[];
  blankActions?: readonly MenuItem[];
  onDeleteSelection?: () => void;
  onRenameSelection?: (id: string) => void;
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
  label,
  actions,
  onDragStart,
  onDragOver,
  onDrop,
  sortBy,
  descending,
  onSort,
  blankActions,
  onDeleteSelection,
  onRenameSelection,
}: LibraryFileBrowserProps) {
  const t = useLibraryText();
  const root = useRef<HTMLDivElement>(null);
  const marquee = useFileMarquee(selectedIds, onSelectionChange);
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
    <div className="yomni-library-file-browser" data-view={view}>
      <div className="yomni-library-file-toolbar">
        <Checkbox
          label={t("Select all files")}
          checked={all}
          indeterminate={selected.length > 0 && !all}
          disabled={disabled || !items.length}
          onCheckedChange={(checked) =>
            onSelectionChange(
              new Set(checked ? items.map((item) => item.id) : []),
            )
          }
        />
        <span className="yomni-library-file-summary" role="status">
          {selected.length
            ? `${t("Selected")} ${selected.length} ${t("items")}`
            : `${items.length} ${t("items")}`}
        </span>
        {selected.length > 0 && selectionActions}
        <div className="yomni-library-file-tools">{toolbar}</div>
        {onSort && (
          <Menu
            label={t("Sort by")}
            className="yomni-library-file-sort"
            triggerContent={
              <Tooltip content={t("Sort by")}>
                <span>
                  <ArrowDownUp size={14} />
                </span>
              </Tooltip>
            }
            items={[
              ...(["name", "updated", "size"] as const).map((key) => ({
                label: {
                  name: t("Name"),
                  updated: t("Modified"),
                  size: t("Size"),
                }[key],
                checked: sortBy === key,
                disabled,
                onSelect: () => onSort(key),
              })),
              {
                label: descending ? t("Sort ascending") : t("Sort descending"),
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
          className="yomni-library-file-views"
          role="group"
          aria-label={t("View")}
        >
          {(["list", "grid"] as const).map((mode) => (
            <Tooltip
              key={mode}
              content={mode === "list" ? t("List view") : t("Grid view")}
            >
              <Button
                variant="quiet"
                size="icon"
                aria-label={mode === "list" ? t("List view") : t("Grid view")}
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
      <Menu
        contextOnly
        disabled={disabled || !blankActions?.length}
        className="yomni-library-file-context"
        label={t("File actions")}
        items={blankActions ?? []}
      >
        {!items.length ? (
          <div className="yomni-library-file-empty">{empty}</div>
        ) : (
          <div
            ref={root}
            role="grid"
            aria-label={label ?? t("Files")}
            aria-multiselectable="true"
            className="yomni-library-file-items"
            tabIndex={0}
            onPointerDown={(event) => {
              if (!disabled) marquee.start(event);
            }}
            onContextMenu={(event) => {
              if (
                !disabled &&
                !(event.target as Element).closest("[data-file-id]")
              )
                onSelectionChange(new Set());
            }}
            onClick={(event) => {
              if (
                event.target === event.currentTarget &&
                !disabled &&
                !marquee.suppressClick.current
              )
                onSelectionChange(new Set());
            }}
            onKeyDown={(event) => {
              if (disabled) return;
              const target = event.target as HTMLElement;
              if (
                event.defaultPrevented ||
                target.closest(
                  "input,.yomni-menu-trigger,[role=menu],[role=dialog]",
                )
              )
                return;
              if (
                (event.ctrlKey || event.metaKey) &&
                event.key.toLowerCase() === "a"
              ) {
                event.preventDefault();
                onSelectionChange(new Set(items.map((item) => item.id)));
              }
              if (event.key === "Escape") onSelectionChange(new Set());
              if (
                event.key === "Delete" &&
                selected.length &&
                onDeleteSelection
              ) {
                event.preventDefault();
                onDeleteSelection();
              }
              if (
                event.key === "F2" &&
                selected.length === 1 &&
                onRenameSelection
              ) {
                event.preventDefault();
                onRenameSelection(selected[0]!.id);
              }
            }}
          >
            {view === "list" && (
              <div role="row" className="yomni-library-file-heading">
                <span role="columnheader" aria-label={t("Select")} />
                {heading("name", t("Name"))}
                <span role="columnheader">{t("Source")}</span>
                {heading("updated", t("Modified"))}
                {heading("size", t("Size"))}
                <span role="columnheader" aria-label={t("Actions")} />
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
                  className="yomni-library-file-entry"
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
                      event.defaultPrevented ||
                      (event.target as Element).closest(
                        "input,.yomni-menu-trigger,[role=menu],[role=dialog]",
                      )
                    )
                      return;
                    if (
                      event.key === "ContextMenu" ||
                      (event.shiftKey && event.key === "F10")
                    ) {
                      if (!isSelected) choose(item.id);
                      return;
                    }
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
                    className="yomni-library-file-check"
                    onClick={(event) => event.stopPropagation()}
                    onDoubleClick={(event) => event.stopPropagation()}
                  >
                    <Checkbox
                      label={`${t("Select")} ${item.name}`}
                      checked={isSelected}
                      disabled={disabled}
                      onCheckedChange={() => choose(item.id, true)}
                    />
                  </span>
                  <span role="gridcell" className="yomni-library-file-name">
                    <span className="yomni-library-file-art" aria-hidden="true">
                      {item.kind === "folder" ? (
                        view === "grid" ? (
                          <LibraryFolderArt count={item.count} />
                        ) : (
                          <Folder size={18} />
                        )
                      ) : (
                        (item.icon ?? <FileTypeIcon path={item.name} />)
                      )}
                    </span>
                    <span className="yomni-library-file-title">{item.name}</span>
                    {item.status && (
                      <span className="yomni-library-file-status">
                        {item.status}
                      </span>
                    )}
                  </span>
                  <span role="gridcell" className="yomni-library-file-source">
                    {item.kind === "folder"
                      ? `${item.count ?? 0} ${t("files")}`
                      : item.source}
                  </span>
                  <span role="gridcell" className="yomni-library-file-updated">
                    {item.updated}
                  </span>
                  <span role="gridcell" className="yomni-library-file-size">
                    {item.kind === "folder" ? "" : item.size}
                  </span>
                  <span role="gridcell" className="yomni-library-file-actions" />
                </div>
              );
              return actions ? (
                <Menu
                  key={item.id}
                  className="yomni-library-file-menu"
                  disabled={disabled}
                  label={`${item.name} ${t("actions")}`}
                  items={actions(item, isSelected ? selected : [item])}
                  onOpenChange={(open) => {
                    if (open && !disabled && !isSelected) choose(item.id);
                  }}
                >
                  {entry}
                </Menu>
              ) : (
                <div key={item.id}>{entry}</div>
              );
            })}
            {marquee.box && (
              <div
                className="yomni-library-file-marquee"
                aria-hidden="true"
                style={marquee.box}
              />
            )}
          </div>
        )}
      </Menu>
    </div>
  );
}
