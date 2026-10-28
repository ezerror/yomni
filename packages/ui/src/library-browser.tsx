"use client";

import type { ReactNode } from "react";
import { FileText, Folder } from "lucide-react";
import { Button, type ButtonProps } from "./primitives.js";
import { cx } from "./provider.js";

export interface LibraryFolderCardProps extends Omit<ButtonProps, "children"> {
  name: string;
  count: number;
  countLabel?: string;
  selected?: boolean;
}

/** A theme-aware folder illustration and an ordinary keyboard-operable button. */
export function LibraryFolderCard({
  name,
  count,
  countLabel = `${count} 篇文档`,
  selected,
  className,
  ...props
}: LibraryFolderCardProps) {
  return (
    <Button
      {...props}
      variant="quiet"
      className={cx("mu-library-folder", className)}
      aria-pressed={selected}
    >
      <span className="mu-library-folder-art" aria-hidden="true">
        <span className="mu-library-folder-back" />
        {count > 0 && (
          <>
            <span className="mu-library-folder-sheet mu-library-folder-sheet-back" />
            <span className="mu-library-folder-sheet mu-library-folder-sheet-front">
              <FileText size={18} strokeWidth={1.4} />
            </span>
          </>
        )}
        <span className="mu-library-folder-glass">
          <Folder size={17} strokeWidth={1.4} />
        </span>
      </span>
      <span className="mu-library-folder-name">{name}</span>
      <span className="mu-library-folder-count">{countLabel}</span>
    </Button>
  );
}

export interface LibraryDocumentItem {
  id: string;
  name: string;
  updated?: ReactNode;
  status?: ReactNode;
  icon?: ReactNode;
}

export interface LibraryDocumentListProps {
  items: readonly LibraryDocumentItem[];
  onOpen: (id: string) => void;
  selectedId?: string;
  disabled?: boolean;
  label?: string;
  columns?: readonly [string, string, string];
  empty?: ReactNode;
}

export function LibraryDocumentList({
  items,
  onOpen,
  selectedId,
  disabled,
  label = "文档列表",
  columns = ["名称", "更新时间", "索引状态"],
  empty,
}: LibraryDocumentListProps) {
  if (!items.length)
    return <div className="mu-library-empty">{empty ?? "暂无文档"}</div>;
  return (
    <div className="mu-library-documents" role="table" aria-label={label}>
      <div role="row" className="mu-library-document-heading">
        {columns.map((text) => (
          <span role="columnheader" key={text}>
            {text}
          </span>
        ))}
      </div>
      <div role="rowgroup">
        {items.map((item) => (
          <div
            role="row"
            key={item.id}
            className="mu-library-document-row"
            data-selected={item.id === selectedId || undefined}
          >
            <span role="cell" className="mu-library-document-name">
              <Button
                variant="quiet"
                onClick={() => onOpen(item.id)}
                disabled={disabled}
              >
                <span className="mu-library-document-icon" aria-hidden="true">
                  {item.icon ?? <FileText size={16} strokeWidth={1.5} />}
                </span>
                <span>{item.name}</span>
              </Button>
            </span>
            <span role="cell" className="mu-library-document-updated">
              {item.updated}
            </span>
            <span role="cell" className="mu-library-document-status">
              {item.status}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
