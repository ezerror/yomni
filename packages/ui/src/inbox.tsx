"use client";
import type { ReactNode } from "react";
import { CollectionDetailLayout } from "./management-workspace.js";
import { Button } from "./primitives.js";
import { ArrowLeft } from "./icons.js";
import { cx, useLabel } from "./provider.js";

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
  showLabel = false,
}: {
  items: readonly InboxListItem[];
  selectedId?: string | undefined;
  onSelect(id: string): void;
  label: string;
  showLabel?: boolean;
}) {
  const t = useLabel();
  if (items.length === 0) return null;
  return (
    <div className="yomni-inbox-group">
      {showLabel && (
        <h2 className="yomni-inbox-list-label">
          {label}
          <span className="yomni-inbox-count">{items.length}</span>
        </h2>
      )}
      <div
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
          const scope =
            event.currentTarget.closest(".yomni-inbox-queue") ??
            event.currentTarget;
          const buttons = Array.from(
            scope.querySelectorAll<HTMLButtonElement>(
              "button[data-inbox-item]",
            ),
          );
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
          const target = buttons[next];
          if (index < 0 || !target) return;
          event.preventDefault();
          target.focus();
          target.click();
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
                <span className="yomni-inbox-item-icon" aria-hidden="true">
                  {item.icon}
                </span>
              )}
              <span className="yomni-inbox-item-title">{item.title}</span>
              <span className="yomni-inbox-item-time">
                {item.unread && (
                  <span className="yomni-inbox-unread">
                    <span className="yomni-visually-hidden">
                      {t("未读", "Unread")}
                    </span>
                  </span>
                )}
                {item.time}
              </span>
              {item.summary && (
                <span className="yomni-inbox-item-summary">{item.summary}</span>
              )}
              {(item.meta || (item.pending && item.status)) && (
                <span className="yomni-inbox-item-meta">
                  <span>{item.meta}</span>
                  {item.pending && item.status && <span>{item.status}</span>}
                </span>
              )}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

export function InboxLayout({
  list,
  toolbar,
  detail,
  className,
}: {
  list: ReactNode;
  toolbar?: ReactNode;
  detail?: ReactNode;
  className?: string;
}) {
  return (
    <CollectionDetailLayout
      className={cx("yomni-inbox-layout", className)}
      list={
        <>
          {toolbar && (
            <div className="yomni-inbox-queue-toolbar">{toolbar}</div>
          )}
          <div className="yomni-inbox-queue">{list}</div>
        </>
      }
      detail={detail}
    />
  );
}

export function InboxDetail({
  title,
  context,
  tools,
  icon,
  meta,
  status,
  actions,
  children,
  onBack,
  backLabel,
}: {
  title?: string | undefined;
  context?: ReactNode;
  tools?: ReactNode;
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
      className="yomni-inbox-detail yomni-workbench-reveal"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          onBack();
        }
      }}
    >
      <header className="yomni-inbox-detail-header">
        <div className="yomni-inbox-detail-bar">
          <Button
            className="yomni-collection-detail-back"
            size="small"
            variant="quiet"
            onClick={onBack}
          >
            <ArrowLeft size={14} />
            {backLabel}
          </Button>
          <div className="yomni-inbox-detail-context">
            {icon && (
              <span className="yomni-inbox-detail-icon" aria-hidden="true">
                {icon}
              </span>
            )}
            {context}
          </div>
          {status && (
            <span className="yomni-inbox-detail-status">{status}</span>
          )}
          {tools && <div className="yomni-inbox-detail-tools">{tools}</div>}
        </div>
        {meta && <div className="yomni-inbox-detail-meta">{meta}</div>}
        {title && <h2 className="yomni-inbox-detail-heading">{title}</h2>}
      </header>
      <div className="yomni-inbox-detail-content">{children}</div>
      {actions && <div className="yomni-inbox-detail-actions">{actions}</div>}
    </section>
  );
}
