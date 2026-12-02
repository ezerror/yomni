"use client";
import { useRef, type ReactNode } from "react";
import { CollectionDetailLayout } from "./management-workspace.js";
import { Button } from "./primitives.js";
import { ArrowLeft } from "./icons.js";
import { cx } from "./provider.js";

export interface InboxListItem {
  id: string;
  title: string;
  summary?: string | undefined;
  meta?: string | undefined;
  time?: string | undefined;
  status?: string | undefined;
  pending?: boolean | undefined;
  unread?: boolean | undefined;
  icon?: ReactNode;
}

/** Presentation only: selection, business state and actions stay with the consumer. */
export function InboxList({
  items,
  selectedId,
  onSelect,
  label,
}: {
  items: readonly InboxListItem[];
  selectedId?: string | undefined;
  onSelect(id: string): void;
  label: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={root}
      className="yomni-inbox-list"
      aria-label={label}
      role="list"
      onKeyDown={(event) => {
        if (
          !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey
        )
          return;
        const buttons = [
          ...(root.current?.querySelectorAll<HTMLButtonElement>(
            "button[data-inbox-item]",
          ) ?? []),
        ];
        const index = buttons.indexOf(
          (event.target as Element).closest<HTMLButtonElement>(
            "button[data-inbox-item]",
          )!,
        );
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? buttons.length - 1
              : Math.max(
                  0,
                  Math.min(
                    buttons.length - 1,
                    index + (event.key === "ArrowDown" ? 1 : -1),
                  ),
                );
        if (!buttons[next]) return;
        event.preventDefault();
        buttons[next]!.focus();
        onSelect(items[next]!.id);
      }}
    >
      {items.map((item) => (
        <div role="listitem" key={item.id}>
          <button
            type="button"
            data-inbox-item={item.id}
            className="yomni-inbox-item"
            aria-current={selectedId === item.id ? "true" : undefined}
            data-pending={item.pending || undefined}
            data-unread={item.unread || undefined}
            onClick={() => onSelect(item.id)}
          >
            {item.icon && (
              <span className="yomni-inbox-item-icon">{item.icon}</span>
            )}
            <span className="yomni-inbox-item-title">{item.title}</span>
            {item.summary && (
              <span className="yomni-inbox-item-summary">{item.summary}</span>
            )}
            {(item.meta || item.time) && (
              <span className="yomni-inbox-item-meta">
                <span>{item.meta}</span>
                <span>{item.time}</span>
              </span>
            )}
            <span className="yomni-inbox-item-state">
              {item.pending ? (
                <span className="yomni-inbox-pending">{item.status}</span>
              ) : item.unread ? (
                <span className="yomni-inbox-unread" />
              ) : null}
            </span>
          </button>
        </div>
      ))}
    </div>
  );
}

export function InboxLayout({
  list,
  detail,
  className,
}: {
  list: ReactNode;
  detail?: ReactNode;
  className?: string;
}) {
  return (
    <CollectionDetailLayout
      className={cx("yomni-inbox-layout", className)}
      list={list}
      detail={detail}
    />
  );
}

export function InboxDetail({
  title,
  icon,
  meta,
  status,
  actions,
  children,
  onBack,
  backLabel,
}: {
  title: string;
  icon?: ReactNode;
  meta?: ReactNode;
  status?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  onBack(): void;
  backLabel: string;
}) {
  return (
    <section
      className="yomni-inbox-detail"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          onBack();
        }
      }}
    >
      <Button
        className="yomni-collection-detail-back"
        size="small"
        variant="quiet"
        onClick={onBack}
      >
        <ArrowLeft size={14} />
        {backLabel}
      </Button>
      <header className="yomni-inbox-detail-header">
        <div className="yomni-inbox-detail-heading">
          {icon && (
            <span className="yomni-inbox-detail-icon" aria-hidden="true">
              {icon}
            </span>
          )}
          <h2>{title}</h2>
        </div>
        {status}
        {meta && <div className="yomni-inbox-detail-meta">{meta}</div>}
      </header>
      <div className="yomni-inbox-detail-content">{children}</div>
      {actions && <div className="yomni-inbox-detail-actions">{actions}</div>}
    </section>
  );
}
