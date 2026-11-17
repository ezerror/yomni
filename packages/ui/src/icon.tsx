"use client";
import type { HTMLAttributes, ReactNode } from "react";
import { cx } from "./provider.js";

export interface IconProps extends HTMLAttributes<HTMLSpanElement> {
  children: ReactNode;
  label?: string;
  size?: "small" | "medium" | "large";
  tint?: "soft" | "normal" | "strong";
  variant?: "tile" | "tag";
}

export function Icon({ children, label, size = "medium", tint = "normal", variant = label ? "tag" : "tile", className, ...props }: IconProps) {
  return <span {...props} className={cx("yomni-icon", `yomni-icon-${variant}`, `yomni-icon-${size}`, `yomni-icon-${tint}`, className)}>{children}{label && <span className="yomni-icon-label">{label}</span>}</span>;
}
