"use client";
import {
  useLayoutEffect,
  useRef,
  useState,
  type HTMLAttributes,
  type ReactNode,
} from "react";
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
}
export function SettingsWorkspace({
  title,
  sidebar,
  children,
  onClose,
  closeLabel = "Close settings",
  showHeader = true,
  className,
  ...props
}: SettingsWorkspaceProps) {
  const layout = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  useLayoutEffect(() => {
    const element = layout.current;
    if (!element) return;
    const update = () =>
      setCompact(element.getBoundingClientRect().width <= 620);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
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
            <button type="button" aria-label={closeLabel} onClick={onClose}>
              <X size={19} />
            </button>
          )}
        </header>
      )}
      <div ref={layout} className="yomni-settings-workspace-layout">
        <AnimatedSidebarProvider open={compact ? false : undefined}>
          {sidebar}
          <AnimatedSidebarInset className="yomni-settings-workspace-content">
            {children}
          </AnimatedSidebarInset>
        </AnimatedSidebarProvider>
      </div>
    </Card>
  );
}
