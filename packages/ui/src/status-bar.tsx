"use client";

import { forwardRef, type ReactNode } from "react";
import { Button, type ButtonProps } from "./primitives.js";
import { Tooltip } from "./tooltip.js";

export function StatusBar({
  label,
  start,
  end,
}: {
  label: string;
  start: ReactNode;
  end: ReactNode;
}) {
  return (
    <footer className="yomni-status-bar" aria-label={label}>
      <div className="yomni-status-bar-items">{start}</div>
      <div className="yomni-status-bar-items">{end}</div>
    </footer>
  );
}

export const StatusBarButton = forwardRef<
  HTMLButtonElement,
  ButtonProps & { label: string }
>(function StatusBarButton({ label, className, ...props }, ref) {
  return (
    <Tooltip content={label}>
      <Button
        {...props}
        ref={ref}
        variant="ghost"
        size="small"
        aria-label={label}
        className={["yomni-status-bar-button", className]
          .filter(Boolean)
          .join(" ")}
      />
    </Tooltip>
  );
});
