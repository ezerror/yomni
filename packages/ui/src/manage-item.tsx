"use client";
import type { HTMLAttributes, ReactNode } from "react";
import { cx } from "./provider.js";
import { Switch } from "./primitives.js";
import { Icon, type IconProps } from "./icon.js";

export function ManageList({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div {...props} className={cx("yomni-manage-list", className)} />;
}

export interface ManageItemProps {
  icon: ReactNode;
  iconSize?: IconProps["size"];
  iconTint?: IconProps["tint"];
  iconBare?: boolean;
  title: string;
  description?: string;
  badge?: ReactNode;
  metadata?: ReactNode;
  status?: ReactNode;
  density?: "default" | "compact";
  actions?: ReactNode;
  enabled?: boolean;
  onEnabledChange?: (enabled: boolean) => void;
  onOpen?: () => void;
  disabled?: boolean;
  variant?: "card" | "row";
  className?: string;
}

export function ManageItem({ icon, iconSize = "medium", iconTint = "normal", iconBare = false, title, description, badge, metadata, status, density = "default", actions, enabled, onEnabledChange, onOpen, disabled, variant = "card", className }: ManageItemProps) {
  return <article className={cx("yomni-manage-item", variant === "row" && "yomni-manage-item-row", density === "compact" && "yomni-manage-item-compact", onOpen && "yomni-manage-item-openable", className)} role={onOpen ? "button" : undefined} tabIndex={onOpen && !disabled ? 0 : undefined} aria-disabled={onOpen && disabled ? true : undefined} onClick={onOpen ? (event) => { if (!disabled && !(event.target as HTMLElement).closest("button,a,input,select,textarea")) onOpen(); } : undefined} onKeyDown={onOpen ? (event) => { if (!disabled && event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); onOpen(); } } : undefined}>
    {iconBare ? icon : <Icon size={iconSize} tint={iconTint} aria-hidden="true">{icon}</Icon>}
    <div className="yomni-manage-item-copy"><strong>{title}</strong>{badge && <span className="yomni-manage-item-badge">{badge}</span>}{description && <small>{description}</small>}</div>
    {metadata && <span className="yomni-manage-item-metadata">{metadata}</span>}
    {status && <span className="yomni-manage-item-status">{status}</span>}
    {actions && <div className="yomni-manage-item-actions">{actions}</div>}
    {enabled !== undefined && onEnabledChange && <Switch label={title} checked={enabled} onCheckedChange={onEnabledChange} disabled={disabled} />}
  </article>;
}
