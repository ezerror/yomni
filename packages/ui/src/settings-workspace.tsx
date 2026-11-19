"use client";
import type { HTMLAttributes, ReactNode } from "react";
import { X } from "./icons.js";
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
  /** Center navigation and content together while keeping forms readable. */
  layout?: "fill" | "bounded";
}
export function SettingsWorkspace({
  title,
  sidebar,
  children,
  onClose,
  closeLabel = "Close settings",
  showHeader = true,
  layout = "fill",
  className,
  ...props
}: SettingsWorkspaceProps) {
  return (
    <Card
      variant="frame"
      className={cx("yomni-settings-workspace", className)}
      data-layout={layout}
      {...props}
    >
      {showHeader && (
        <header className="yomni-settings-workspace-topbar">
          <strong>{title}</strong>
          {onClose && (
            <button type="button" aria-label={closeLabel} onClick={onClose}>
              <X size={19} />
            </button>
          )}
        </header>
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
