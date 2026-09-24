"use client";
import { forwardRef, type HTMLAttributes } from "react";
import { cx } from "./provider.js";

export const ScrollArea = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(function ScrollArea({ className, children, ...props }, ref) {
  return <div {...props} ref={ref} className={cx("mu-scroll-area", className)}>{children}</div>;
});
