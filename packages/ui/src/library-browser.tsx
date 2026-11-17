import { useLibraryText } from "./library-text.js";
("use client");
import { useRef, type ReactNode, type DragEvent } from "react";
import {
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  Library,
} from "./icons.js";
import { Button, type ButtonProps } from "./primitives.js";
import { Menu, type MenuItem } from "./menu.js";
import { cx } from "./provider.js";

export interface LibraryFolderCardProps extends Omit<ButtonProps, "children"> {
  name: string;
  count: number;
  countLabel?: string;
  selected?: boolean;
}
/** Shared folder artwork; usable by selectable file browsers without nested buttons. */
export function LibraryFolderArt({ count = 0 }: { count?: number }) {
  return (
    <span className="yomni-library-folder-art" aria-hidden="true">
      <span className="yomni-library-folder-back" />
      {count > 0 && (
        <>
          <span className="yomni-library-folder-paper yomni-library-folder-paper-back" />
          <span className="yomni-library-folder-paper yomni-library-folder-paper-front">
            <span />
          </span>
        </>
      )}
      <span className="yomni-library-folder-face" />
      <span className="yomni-library-folder-shine" />
    </span>
  );
}
export function LibraryFolderCard({
  name,
  count,
  countLabel,
  selected,
  className,
  ...props
}: LibraryFolderCardProps) {
  const t = useLibraryText();
  return (
    <Button
      {...props}
      variant="quiet"
      className={cx("yomni-library-folder", className)}
      aria-pressed={selected}
    >
      <LibraryFolderArt count={count} />
      <span className="yomni-library-folder-name">{name}</span>
      <span className="yomni-library-folder-count">
        {countLabel ?? `${count} ${t("files")}`}
      </span>
    </Button>
  );
}

export interface LibraryTreeNode {
  id: string;
  name: string;
  kind?: "library" | "folder";
  count?: number;
  children?: readonly LibraryTreeNode[];
  draggable?: boolean;
}
export interface LibraryTreeProps {
  disabled?: boolean;
  nodes: readonly LibraryTreeNode[];
  selectedId?: string;
  expanded: ReadonlySet<string>;
  onExpandedChange: (id: string, expanded: boolean) => void;
  onOpen: (id: string) => void;
  actions?: (node: LibraryTreeNode) => readonly MenuItem[];
  onDragStart?: (id: string, event: DragEvent) => void;
  onDrop?: (id: string, event: DragEvent) => void;
  onDragOver?: (id: string, event: DragEvent) => void;
  label?: string;
}
export function LibraryTree({
  disabled,
  nodes,
  selectedId,
  expanded,
  onExpandedChange,
  onOpen,
  actions,
  onDragStart,
  onDrop,
  onDragOver,
  label,
}: LibraryTreeProps) {
  const t = useLibraryText();
  const root = useRef<HTMLDivElement>(null);
  const focus = (id?: string) => {
    if (id)
      root.current
        ?.querySelector<HTMLButtonElement>(`[data-tree-id="${CSS.escape(id)}"]`)
        ?.focus();
  };
  const render = (
    items: readonly LibraryTreeNode[],
    depth = 0,
    parent = "",
  ): ReactNode =>
    items.map((node) => {
      const open = expanded.has(node.id),
        hasChildren = !!node.children?.length;
      const row = (
        <Button
          variant="quiet"
          className="yomni-library-tree-item"
          disabled={disabled}
          role="treeitem"
          aria-level={depth + 1}
          aria-expanded={hasChildren ? open : undefined}
          aria-selected={selectedId === node.id}
          data-tree-id={node.id}
          style={{ paddingLeft: 8 + depth * 18 }}
          draggable={node.draggable}
          onDragStart={(event) => onDragStart?.(node.id, event)}
          onDragOver={(event) => onDragOver?.(node.id, event)}
          onDrop={(event) => onDrop?.(node.id, event)}
          onClick={(event) => {
            if (
              (event.target as Element).closest("[data-tree-disclosure]") &&
              hasChildren
            )
              onExpandedChange(node.id, !open);
            else {
              onOpen(node.id);
              if (hasChildren) onExpandedChange(node.id, true);
            }
          }}
          onKeyDown={(event) => {
            const buttons = Array.from(
                root.current?.querySelectorAll<HTMLButtonElement>(
                  '[role="treeitem"]',
                ) ?? [],
              ),
              index = buttons.indexOf(event.currentTarget);
            if (
              [
                "ArrowUp",
                "ArrowDown",
                "Home",
                "End",
                "ArrowRight",
                "ArrowLeft",
              ].includes(event.key)
            )
              event.preventDefault();
            if (event.key === "ArrowDown")
              buttons[Math.min(index + 1, buttons.length - 1)]?.focus();
            if (event.key === "ArrowUp")
              buttons[Math.max(0, index - 1)]?.focus();
            if (event.key === "Home") buttons[0]?.focus();
            if (event.key === "End") buttons.at(-1)?.focus();
            if (event.key === "ArrowRight" && hasChildren) {
              if (!open) onExpandedChange(node.id, true);
              else focus(node.children?.[0]?.id);
            }
            if (event.key === "ArrowLeft") {
              if (hasChildren && open) onExpandedChange(node.id, false);
              else focus(parent);
            }
          }}
        >
          <span
            data-tree-disclosure
            className="yomni-library-tree-chevron"
            aria-hidden="true"
          >
            {hasChildren ? (
              <ChevronRight
                size={12}
                style={{ transform: open ? "rotate(90deg)" : undefined }}
              />
            ) : null}
          </span>
          {node.kind === "library" ? (
            <Library size={15} />
          ) : (
            <Folder size={15} />
          )}
          <span className="yomni-library-tree-name">{node.name}</span>
          {node.count !== undefined && <small>{node.count}</small>}
        </Button>
      );
      return (
        <div role="none" key={node.id} className="yomni-library-tree-node">
          {actions ? (
            <Menu
              className="yomni-library-tree-menu"
              label={node.name + " " + t("actions")}
              items={actions(node)}
            >
              {row}
            </Menu>
          ) : (
            row
          )}
          {hasChildren && open && (
            <div role="group" className="yomni-library-tree-group">
              {render(node.children!, depth + 1, node.id)}
            </div>
          )}
        </div>
      );
    });
  return (
    <div
      ref={root}
      role="tree"
      aria-label={label ?? t("Library folders")}
      className="yomni-library-tree"
    >
      {render(nodes)}
    </div>
  );
}

export interface LibraryDocumentItem {
  id: string;
  name: string;
  updated?: ReactNode;
  source?: ReactNode;
  size?: ReactNode;
  status?: ReactNode;
  icon?: ReactNode;
}
export interface LibraryDocumentListProps {
  items: readonly LibraryDocumentItem[];
  onOpen: (id: string) => void;
  selectedId?: string;
  disabled?: boolean;
  label?: string;
  empty?: ReactNode;
  actions?: (item: LibraryDocumentItem) => readonly MenuItem[];
  onDragStart?: (id: string, event: DragEvent) => void;
  sortBy?: "name" | "updated" | "size";
  descending?: boolean;
  onSort?: (column: "name" | "updated" | "size") => void;
}
export function LibraryDocumentList({
  items,
  onOpen,
  selectedId,
  disabled,
  label,
  empty,
  actions,
  onDragStart,
  sortBy,
  descending,
  onSort,
}: LibraryDocumentListProps) {
  const t = useLibraryText();
  const heading = (key: "name" | "updated" | "size", name: string) => (
    <span
      role="columnheader"
      aria-sort={
        sortBy === key ? (descending ? "descending" : "ascending") : undefined
      }
    >
      <Button
        size="small"
        variant="quiet"
        onClick={() => onSort?.(key)}
        disabled={!onSort}
      >
        {name}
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
    <div
      className="yomni-library-documents"
      role="table"
      aria-label={label ?? t("Documents")}
    >
      <div role="row" className="yomni-library-document-heading">
        {heading("name", t("Name"))}
        <span role="columnheader">{t("Source")}</span>
        {heading("updated", t("Modified"))}
        {heading("size", t("Size"))}
        <span role="columnheader" aria-label={t("Actions")} />
      </div>
      {!items.length ? (
        <div className="yomni-library-empty">
          {empty ?? t("No documents in this folder")}
        </div>
      ) : (
        <div role="rowgroup">
          {items.map((item) => {
            const row = (
              <div
                role="row"
                className="yomni-library-document-row"
                data-selected={item.id === selectedId || undefined}
                draggable={!!onDragStart}
                onDragStart={(event) => onDragStart?.(item.id, event)}
              >
                <span role="cell" className="yomni-library-document-name">
                  <Button
                    variant="quiet"
                    onClick={() => onOpen(item.id)}
                    disabled={disabled}
                  >
                    <span
                      className="yomni-library-document-icon"
                      aria-hidden="true"
                    >
                      {item.icon ?? <FileText size={17} />}
                    </span>
                    <span>{item.name}</span>
                  </Button>
                </span>
                <span role="cell" className="yomni-library-document-source">
                  {item.source}
                </span>
                <span role="cell" className="yomni-library-document-updated">
                  {item.updated}
                </span>
                <span role="cell" className="yomni-library-document-size">
                  {item.size}
                </span>
                <span role="cell" className="yomni-library-document-actions" />
              </div>
            );
            return actions ? (
              <Menu
                className="yomni-library-row-menu"
                key={item.id}
                label={item.name + " " + t("actions")}
                items={actions(item)}
              >
                {row}
              </Menu>
            ) : (
              <div key={item.id}>{row}</div>
            );
          })}
        </div>
      )}
    </div>
  );
}
