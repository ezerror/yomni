import { Tooltip } from "./tooltip.js";
"use client";
import { forwardRef, type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode } from "react";
import { X } from "lucide-react";
import { cx } from "./provider.js";

export const PanelDockSurface = forwardRef<HTMLElement, HTMLAttributes<HTMLElement>>(function PanelDockSurface({ className, ...props }, ref) {
  return <aside {...props} ref={ref} className={cx("mu-panel-dock", className)} />;
});
export function PanelDockHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div {...props} className={cx("mu-panel-dock-header", className)} />;
}
export function PanelDockToolbar({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div {...props} className={cx("mu-panel-dock-toolbar", className)} />;
}
export function PanelDockTab({ active, icon, children, title, closeLabel = "Close tab", onSelect, onClose, className }: {
  active?: boolean;
  icon?: ReactNode;
  children: ReactNode;
  title?: string;
  closeLabel?: string;
  onSelect?: () => void;
  onClose?: () => void;
  className?: string;
}) {
  return <div className={cx("mu-panel-dock-tab", active && "is-active", className)}>
    <Tooltip content={title}><button type="button" role="tab" aria-selected={active}  onClick={onSelect}>{icon}<span>{children}</span></button></Tooltip>
    {onClose && <button type="button" className="mu-panel-dock-tab-close" aria-label={closeLabel} onClick={onClose}><X size={13} /></button>}
  </div>;
}
export function PanelDockContent({ active = true, className, ...props }: HTMLAttributes<HTMLDivElement> & { active?: boolean }) {
  return <div {...props} role="tabpanel" hidden={!active} className={cx("mu-panel-dock-content", className)} />;
}
export function PanelDockLauncher({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div {...props} className={cx("mu-panel-dock-launcher", className)} />;
}
export const PanelResizeHandle = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(function PanelResizeHandle({ className, ...props }, ref) {
  return <div {...props} ref={ref} className={cx("mu-panel-resize-handle", className)} />;
});
export const PanelDockAction = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement>>(function PanelDockAction({ className, ...props }, ref) {
  return <button {...props} ref={ref} type="button" className={cx("mu-panel-dock-action", className)} />;
});
