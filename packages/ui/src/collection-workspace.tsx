"use client";
import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { cx, useLabel } from "./provider.js";
import { Button } from "./primitives.js";

/** Controlled checkbox with native keyboard semantics and partial-page selection. */
export function Checkbox({
  label,
  checked,
  indeterminate = false,
  disabled,
  onCheckedChange,
}: {
  label: string;
  checked: boolean;
  indeterminate?: boolean;
  disabled?: boolean;
  onCheckedChange(checked: boolean): void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return (
    <label className="yomni-checkbox">
      <input
        ref={ref}
        type="checkbox"
        aria-label={label}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onCheckedChange(event.target.checked)}
      />
    </label>
  );
}

/** A compact management surface; business state and data loading remain with the caller. */
export function CollectionWorkspace({
  toolbar,
  sidebar,
  selection,
  footer,
  children,
  label,
}: {
  toolbar: ReactNode;
  sidebar?: ReactNode;
  selection?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  label: string;
}) {
  return (
    <section className="yomni-collection-workspace" aria-label={label}>
      {toolbar}
      <div
        className={cx(
          "yomni-collection-workspace-body",
          !!sidebar && "yomni-collection-workspace-split",
        )}
      >
        {sidebar && (
          <aside className="yomni-collection-sidebar">{sidebar}</aside>
        )}
        <div className="yomni-collection-main">
          {selection && (
            <div className="yomni-collection-selection">{selection}</div>
          )}
          {children}
          {footer}
        </div>
      </div>
    </section>
  );
}

export interface CollectionColumn<T> {
  key: string;
  header: ReactNode;
  width?: CSSProperties["width"];
  render(item: T): ReactNode;
}
export function CollectionTable<T>({
  columns,
  items,
  rowKey,
  label,
}: {
  columns: readonly CollectionColumn<T>[];
  items: readonly T[];
  rowKey(item: T): string;
  label: string;
}) {
  return (
    <div className="yomni-collection-table-scroll">
      <table className="yomni-collection-table" aria-label={label}>
        <colgroup>
          {columns.map((column) => (
            <col key={column.key} style={{ width: column.width }} />
          ))}
        </colgroup>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column.key} scope="col">
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={rowKey(item)}>
              {columns.map((column) => (
                <td key={column.key}>{column.render(item)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function CollectionState({
  title,
  icon,
  fill = false,
  variant = "default",
  description,
  action,
  busy = false,
  error = false,
  placement = "content",
}: {
  title: string;
  icon?: ReactNode;
  fill?: boolean;
  variant?: "default" | "outlined";
  description?: string;
  action?: ReactNode;
  busy?: boolean;
  error?: boolean;
  placement?: "content" | "centered";
}) {
  return (
    <div
      className={cx(
        "yomni-collection-state",
        fill && "yomni-collection-state-fill",
        variant === "outlined" && "yomni-collection-state-outlined",
        placement === "centered" && "yomni-collection-state-centered",
      )}
      role={error ? "alert" : "status"}
      aria-busy={busy}
    >
      {icon && (
        <span className="yomni-collection-state-icon" aria-hidden="true">
          {icon}
        </span>
      )}
      <strong>{title}</strong>
      {description && <p>{description}</p>}
      {action}
    </div>
  );
}

/** Zero-based page; total must describe the current filtered collection. */
export function CollectionPagination({
  page,
  pageSize,
  total,
  disabled,
  onPageChange,
}: {
  page: number;
  pageSize: number;
  total: number;
  disabled?: boolean;
  onPageChange(page: number): void;
}) {
  const t = useLabel();
  return (
    <nav
      className="yomni-collection-pagination"
      aria-label={t("分页", "Pagination")}
    >
      <span role="status">
        {total
          ? `${page * pageSize + 1}–${Math.min((page + 1) * pageSize, total)} / ${total}`
          : t("0 条记录", "0 records")}
      </span>
      <Button
        size="small"
        variant="quiet"
        disabled={disabled || page === 0}
        onClick={() => onPageChange(page - 1)}
      >
        {t("上一页", "Previous")}
      </Button>
      <span>{t(`第 ${page + 1} 页`, `Page ${page + 1}`)}</span>
      <Button
        size="small"
        variant="quiet"
        disabled={disabled || (page + 1) * pageSize >= total}
        onClick={() => onPageChange(page + 1)}
      >
        {t("下一页", "Next")}
      </Button>
    </nav>
  );
}
