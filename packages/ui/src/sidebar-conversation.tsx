"use client";
import type { ReactElement, ReactNode } from "react";
import { Menu, type MenuItem } from "./menu.js";
import { Tooltip } from "./tooltip.js";
import { ChevronDown, ChevronRight, Folder } from "./icons.js";
import { cx } from "./provider.js";

/** Neutral sidebar preview with room for the full title and its context. */
export function SidebarConversationPreview({
  title,
  project,
  activity,
  time,
  open,
  children,
}: {
  title: string;
  project?: string | undefined;
  activity?: string | undefined;
  time?: { value: string; label: string } | undefined;
  open?: boolean | undefined;
  children: ReactElement;
}) {
  return (
    <Tooltip
      variant="preview"
      side="right"
      align="start"
      delay={400}
      open={open}
      content={
        <div className="yomni-sidebar-chat-preview">
          <div className="yomni-sidebar-chat-preview-heading">
            <strong>{title}</strong>
            {time && <time dateTime={time.value}>{time.label}</time>}
          </div>
          {(project || activity) && (
            <div className="yomni-sidebar-chat-preview-detail">
              {project && (
                <span>
                  <Folder size={14} aria-hidden="true" />
                  {project}
                </span>
              )}
              {activity && <span>{activity}</span>}
            </div>
          )}
        </div>
      }
    >
      {children}
    </Tooltip>
  );
}

/** Controlled disclosure; selecting the group remains an independent action. */
export function SidebarGroupToggle({
  expanded,
  onToggle,
  label,
  children,
  className,
}: {
  expanded: boolean;
  onToggle(): void;
  label?: string;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={cx("yomni-sidebar-group-toggle", className)}
      aria-expanded={expanded}
      aria-label={label}
      onClick={onToggle}
    >
      {children}
      {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
    </button>
  );
}

/** Shared menu, status and quick-action placement. Consumers supply business content. */
export function SidebarConversationRow({
  children,
  status,
  className,
  actionsLabel,
  items,
  quickAction,
  onOpenChange,
}: {
  children: ReactNode;
  status?: ReactNode;
  className?: string;
  onOpenChange?: (open: boolean) => void;
  actionsLabel: string;
  items: readonly MenuItem[];
  quickAction?: {
    label: string;
    icon: ReactNode;
    disabled?: boolean;
    projectPinned?: boolean;
    onSelect(): void;
  };
}) {
  return (
    <Menu
      className={cx("yomni-sidebar-conversation-row", className)}
      label={actionsLabel}
      items={items}
      onOpenChange={onOpenChange}
    >
      {children}
      {status}
      {quickAction && (
        <Tooltip content={quickAction.label}>
          <button
            type="button"
            className="conversation-pin"
            data-project-pinned={quickAction.projectPinned || undefined}
            disabled={quickAction.disabled}
            aria-label={quickAction.label}
            onClick={quickAction.onSelect}
          >
            {quickAction.icon}
          </button>
        </Tooltip>
      )}
    </Menu>
  );
}
