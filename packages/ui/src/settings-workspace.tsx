"use client";
import type { HTMLAttributes, ReactNode } from "react";
import { X } from "./icons.js";
import { IconButton } from "./primitives.js";
import { Tooltip } from "./tooltip.js";
import { Card } from "./card.js";
import {
  AnimatedSidebarInset,
  AnimatedSidebarProvider,
} from "./animated-sidebar.js";
import { cx } from "./provider.js";

export interface SettingsWorkspaceProps extends HTMLAttributes<HTMLDivElement> {
  title: string;
  sidebar: ReactNode;
  children: ReactNode;
  onClose?: () => void;
  closeLabel?: string;
  showHeader?: boolean;
  /** Container-sized navigation used when the sidebar no longer fits. */
  compactNavigation?: ReactNode;
}
export function SettingsWorkspace({
  title,
  sidebar,
  children,
  onClose,
  closeLabel = "Close settings",
  showHeader = true,
  compactNavigation,
  className,
  ...props
}: SettingsWorkspaceProps) {
  return (
    <Card
      variant="frame"
      className={cx("yomni-settings-workspace", className)}
      {...props}
    >
      {showHeader && (
        <header className="yomni-settings-workspace-topbar">
          <strong>{title}</strong>
          {onClose && (
            <Tooltip content={closeLabel}>
              <IconButton
                variant="quiet"
                size="icon"
                aria-label={closeLabel}
                onClick={onClose}
              >
                <X size={14} />
              </IconButton>
            </Tooltip>
          )}
        </header>
      )}
      {compactNavigation && (
        <div className="yomni-settings-compact-navigation">
          {compactNavigation}
        </div>
      )}
      <div className="yomni-settings-workspace-layout">
        <AnimatedSidebarProvider>
          {sidebar}
          <AnimatedSidebarInset className="yomni-settings-workspace-content">
            {children}
          </AnimatedSidebarInset>
        </AnimatedSidebarProvider>
      </div>
    </Card>
  );
}
