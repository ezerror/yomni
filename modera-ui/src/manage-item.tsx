"use client";
import type { ReactNode } from "react";
import { cx } from "./provider.js";
import { Switch } from "./primitives.js";
import { Icon, type IconProps } from "./icon.js";

export interface ManageItemProps {
  icon: ReactNode;
  iconSize?: IconProps["size"];
  iconTint?: IconProps["tint"];
  title: string;
  description?: string;
  badge?: ReactNode;
  actions?: ReactNode;
  enabled?: boolean;
  onEnabledChange?: (enabled: boolean) => void;
  onOpen?: () => void;
  disabled?: boolean;
  variant?: "card" | "row";
  className?: string;
}

export function ManageItem({ icon, iconSize = "medium", iconTint = "normal", title, description, badge, actions, enabled, onEnabledChange, onOpen, disabled, variant = "card", className }: ManageItemProps) {
  return <article className={cx("mu-manage-item", variant === "row" && "mu-manage-item-row", className)}>
    <Icon size={iconSize} tint={iconTint} aria-hidden="true">{icon}</Icon>
    <div className="mu-manage-item-copy">{onOpen ? <button type="button" disabled={disabled} onClick={onOpen}>{title}</button> : <strong>{title}</strong>}{badge && <span className="mu-manage-item-badge">{badge}</span>}{description && <small>{description}</small>}</div>
    {actions && <div className="mu-manage-item-actions">{actions}</div>}
    {enabled !== undefined && onEnabledChange && <Switch label={title} checked={enabled} onCheckedChange={onEnabledChange} disabled={disabled} />}
  </article>;
}
