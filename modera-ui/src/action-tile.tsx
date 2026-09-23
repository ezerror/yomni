"use client";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { cx } from "./provider.js";

export interface ActionTileProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "title"> {
  icon: ReactNode;
  title: string;
  description?: string;
}

export function ActionTile({ icon, title, description, className, type = "button", ...props }: ActionTileProps) {
  return <button {...props} type={type} className={cx("mu-action-tile", className)}>
    <span className="mu-action-tile-icon" aria-hidden="true">{icon}</span>
    <span className="mu-action-tile-copy"><strong>{title}</strong>{description && <small>{description}</small>}</span>
    <ChevronRight size={17} aria-hidden="true" />
  </button>;
}
