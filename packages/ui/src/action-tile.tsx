"use client";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { ChevronRight } from "./icons.js";
import { cx } from "./provider.js";
import { Icon, type IconProps } from "./icon.js";

export interface ActionTileProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "title"> {
  icon: ReactNode;
  iconSize?: IconProps["size"];
  iconTint?: IconProps["tint"];
  title: string;
  description?: string;
}

export function ActionTile({ icon, iconSize = "small", iconTint = "soft", title, description, className, type = "button", ...props }: ActionTileProps) {
  return <button {...props} type={type} className={cx("yomni-action-tile", className)}>
    <Icon size={iconSize} tint={iconTint} aria-hidden="true">{icon}</Icon>
    <span className="yomni-action-tile-copy"><strong>{title}</strong>{description && <small>{description}</small>}</span>
    <ChevronRight size={17} aria-hidden="true" />
  </button>;
}
