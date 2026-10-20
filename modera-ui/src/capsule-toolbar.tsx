"use client";
import { forwardRef, type ButtonHTMLAttributes, type HTMLAttributes } from "react";
import { cx } from "./provider.js";
import { Tooltip } from "./tooltip.js";

/** Compact desktop control island; also normalizes shared Menu triggers. */
export const CapsuleGroup = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(function CapsuleGroup({ className, role = "group", ...props }, ref) {
  return <div {...props} ref={ref} role={role} className={cx("mu-capsule-group", className)} />;
});
export type CapsuleButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { hoverTone?: "neutral" | "accent" };
export const CapsuleButton = forwardRef<HTMLButtonElement, CapsuleButtonProps>(function CapsuleButton({ className, title, type = "button", hoverTone = "neutral", ...props }, ref) {
  const button = <button {...props} ref={ref} type={type} data-hover-tone={hoverTone} aria-label={props["aria-label"] ?? title} className={cx("mu-capsule-button", className)} />;
  return title ? <Tooltip content={title}>{button}</Tooltip> : button;
});
