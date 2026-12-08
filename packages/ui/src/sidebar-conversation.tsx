"use client";
import type { ReactElement, ReactNode } from "react";
import { Menu, type MenuItem } from "./menu.js";
import { Tooltip } from "./tooltip.js";
import {
  ChevronDown,
  ChevronRight,
  CircleDot,
  Folder,
  GitBranch,
  GitFork,
} from "./icons.js";
import { cx } from "./provider.js";
import { SidebarOverflowTitle } from "./sidebar-overflow-title.js";

type ConversationTime = { value: string; label: string };

interface ConversationWorktree {
  name?: string | undefined;
  branch?: string | undefined;
  commit?: string | undefined;
}

function ConversationWorktreeLabel({
  name,
  branch,
  commit,
  preferRef = false,
}: ConversationWorktree & { preferRef?: boolean }) {
  const ref = branch ?? commit;
  const Icon = name ? GitFork : commit ? CircleDot : GitBranch;
  const first = preferRef ? (ref ?? name) : (name ?? ref);
  const second = preferRef ? name : ref;
  return (
    <span className="yomni-sidebar-worktree-label">
      <Icon size={13} aria-hidden="true" />
      <span className="yomni-sidebar-worktree-primary">{first}</span>
      {second && second !== first && (
        <span className="yomni-sidebar-worktree-secondary">
          <span aria-hidden="true">· </span>{second}
        </span>
      )}
    </span>
  );
}

export function SidebarConversationCardContent({
  title,
  project,
  worktree,
  time,
  detail,
  descriptionId,
}: {
  title: string;
  project?: string | undefined;
  worktree?: ConversationWorktree | undefined;
  time?: ConversationTime | undefined;
  detail?: string | undefined;
  descriptionId?: string | undefined;
}) {
  return (
    <span className="yomni-sidebar-card-content">
      <span className="yomni-sidebar-card-heading">
        <SidebarOverflowTitle>{title}</SidebarOverflowTitle>
        {time && (
          <time className="yomni-sidebar-card-time" dateTime={time.value}>
            {time.label}
          </time>
        )}
      </span>
      {(project || worktree || detail) && (
        <span className="yomni-sidebar-card-meta" id={descriptionId}>
          {worktree && <ConversationWorktreeLabel {...worktree} preferRef />}
          {project && (
            <span className="yomni-sidebar-card-project">
              {!worktree && <Folder size={13} aria-hidden="true" />}
              <span>{project}</span>
            </span>
          )}
          {detail && <span className="yomni-sidebar-card-detail">{detail}</span>}
        </span>
      )}
    </span>
  );
}

/** Neutral sidebar preview with room for the full title and its context. */
export function SidebarConversationPreview({
  title,
  project,
  activity,
  worktree,
  time,
  open,
  children,
}: {
  title: string;
  project?: string | undefined;
  activity?: string | undefined;
  worktree?: ConversationWorktree | undefined;
  time?: ConversationTime | undefined;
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
          {(project || activity || worktree) && (
            <div className="yomni-sidebar-chat-preview-detail">
              {project && (
                <span>
                  <Folder size={14} aria-hidden="true" />
                  {project}
                </span>
              )}
              {worktree && <ConversationWorktreeLabel {...worktree} />}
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
  card = false,
  status,
  className,
  actionsLabel,
  items,
  quickAction,
  onOpenChange,
}: {
  children: ReactNode;
  card?: boolean;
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
      className={cx("yomni-sidebar-conversation-row", card && "yomni-sidebar-conversation-card", className)}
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
