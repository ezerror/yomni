"use client";
import type { ReactNode } from "react";
import {
  ArrowUpRight,
  MessageSquare,
  LayoutGrid,
  List,
  PanelLeftClose,
} from "./icons.js";
import { Button, IconButton } from "./primitives.js";
import { Tooltip } from "./tooltip.js";

export function ProjectRail({
  items,
  activeId,
  onSelect,
  onClose,
  label,
  closeLabel,
  disabled,
}: {
  items: readonly { id: string; name: string; icon?: ReactNode }[];
  activeId?: string | undefined;
  label: string;
  closeLabel: string;
  disabled?: boolean;
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  return (
    <nav className="yomni-project-rail" aria-label={label}>
      <div>
        {items.map((item) => (
          <Tooltip key={item.id} content={item.name}>
            <IconButton
              variant="ghost"
              type="button"
              aria-label={item.name}
              aria-current={activeId === item.id ? "page" : undefined}
              disabled={disabled}
              onClick={() => onSelect(item.id)}
            >
              {item.icon ?? (
                <span aria-hidden="true">
                  {Array.from(item.name.trim())[0]?.toUpperCase()}
                </span>
              )}
            </IconButton>
          </Tooltip>
        ))}
      </div>
      <Tooltip content={closeLabel}>
        <IconButton
          type="button"
          variant="ghost"
          aria-label={closeLabel}
          onClick={onClose}
        >
          <PanelLeftClose size={15} />
        </IconButton>
      </Tooltip>
    </nav>
  );
}

export function LayoutToggle({
  grid,
  onChange,
  listLabel,
  gridLabel,
}: {
  grid: boolean;
  onChange: (next: boolean) => void;
  listLabel: string;
  gridLabel: string;
}) {
  const label = grid ? listLabel : gridLabel;
  const Icon = grid ? List : LayoutGrid;
  return (
    <Tooltip content={label}>
      <IconButton
        type="button"
        variant="ghost"
        className="yomni-layout-toggle"
        aria-label={label}
        onClick={() => onChange(!grid)}
      >
        <Icon key={label} size={14} />
      </IconButton>
    </Tooltip>
  );
}

/** A proportion, not simulated per-line history. The adjacent counts carry the accessible values. */
export function ChangeMeter({
  added,
  removed,
}: {
  added: number;
  removed: number;
}) {
  const total = added + removed;
  if (!total) return null;
  return (
    <span className="yomni-change-meter" aria-hidden="true">
      <span style={{ flex: added }} />
      <span style={{ flex: removed }} />
    </span>
  );
}

export function ResumeList({
  title,
  items,
}: {
  title: string;
  items: readonly {
    id: string;
    title: string;
    time: string;
    open: () => void;
  }[];
}) {
  if (!items.length) return null;
  return (
    <section
      className="yomni-resume-list yomni-workspace-reveal"
      aria-label={title}
    >
      <strong>{title}</strong>
      {items.map((item) => (
        <Button type="button" variant="ghost" key={item.id} onClick={item.open}>
          <MessageSquare size={14} />
          <span>{item.title}</span>
          <time>{item.time}</time>
          <ArrowUpRight size={13} />
        </Button>
      ))}
    </section>
  );
}
