"use client";
import type { HTMLAttributes, ReactNode } from "react";
import { X } from "lucide-react";
import { Card } from "./card.js";
import { AnimatedSidebarInset, AnimatedSidebarProvider } from "./animated-sidebar.js";
import { cx } from "./provider.js";

export interface SettingsWorkspaceProps extends HTMLAttributes<HTMLDivElement> {
  title: string;
  sidebar: ReactNode;
  children: ReactNode;
  onClose?: () => void;
  closeLabel?: string;
}
export function SettingsWorkspace({ title, sidebar, children, onClose, closeLabel = "Close settings", className, ...props }: SettingsWorkspaceProps) {
  return <Card variant="frame" className={cx("mu-settings-workspace", className)} {...props}>
    <header className="mu-settings-workspace-topbar"><strong>{title}</strong>{onClose && <button type="button" aria-label={closeLabel} onClick={onClose}><X size={19} /></button>}</header>
    <div className="mu-settings-workspace-layout"><AnimatedSidebarProvider>{sidebar}<AnimatedSidebarInset className="mu-settings-workspace-content">{children}</AnimatedSidebarInset></AnimatedSidebarProvider></div>
  </Card>;
}
