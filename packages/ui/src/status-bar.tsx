"use client";

import { forwardRef, type ReactNode } from "react";
import { Menu, type MenuItem } from "./menu.js";
import { Button, type ButtonProps } from "./primitives.js";
import { Tooltip } from "./tooltip.js";

export function StatusBar({
  label,
  start,
  end,
  contextMenu,
}: {
  label: string;
  start: ReactNode;
  end: ReactNode;
  contextMenu?: readonly MenuItem[];
}) {
  const items = (
    <div
      className="yomni-status-bar-content"
      onContextMenu={(event) => {
        if (!event.currentTarget.contains(event.target as Node)) {
          event.stopPropagation();
        }
      }}
      onKeyDown={(event) => {
        if (
          (event.key === "ContextMenu" ||
            (event.shiftKey && event.key === "F10")) &&
          !event.currentTarget.contains(event.target as Node)
        ) {
          event.stopPropagation();
        }
      }}
    >
      <div className="yomni-status-bar-items">{start}</div>
      <div className="yomni-status-bar-items">{end}</div>
    </div>
  );
  return (
    <footer className="yomni-status-bar" aria-label={label}>
      {contextMenu?.length ? (
        <Menu
          className="yomni-status-bar-context"
          label={label}
          size="compact"
          contextOnly
          items={contextMenu}
        >
          {items}
        </Menu>
      ) : (
        items
      )}
    </footer>
  );
}

export const StatusBarButton = forwardRef<
  HTMLButtonElement,
  ButtonProps & { label: string }
>(function StatusBarButton({ label, className, ...props }, ref) {
  return (
    <Tooltip
      content={label}
      disabled={
        props["aria-expanded"] === true || props["aria-expanded"] === "true"
      }
    >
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
