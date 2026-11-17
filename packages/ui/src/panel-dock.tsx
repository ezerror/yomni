"use client";
export * from "./panel-tab-strip.js";
import { forwardRef, type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode } from "react";
import { Tooltip } from "./tooltip.js";
import { X } from "./icons.js";
import { cx } from "./provider.js";

export const PanelDockSurface = forwardRef<HTMLElement, HTMLAttributes<HTMLElement>>(function PanelDockSurface({ className, ...props }, ref) {
  return <aside {...props} ref={ref} className={cx("yomni-panel-dock", className)} />;
});
export function PanelDockHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div {...props} className={cx("yomni-panel-dock-header", className)} />;
}
export function PanelDockToolbar({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div {...props} className={cx("yomni-panel-dock-toolbar", className)} />;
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
  return <div className={cx("yomni-panel-dock-tab", active && "is-active", className)}>
    <Tooltip content={title}><button type="button" role="tab" aria-selected={active} onClick={onSelect}>{icon}<span>{children}</span></button></Tooltip>
    {onClose && <button type="button" className="yomni-panel-dock-tab-close" aria-label={closeLabel} onClick={onClose}><X size={13} /></button>}
  </div>;
}
export function PanelDockContent({ active = true, className, ...props }: HTMLAttributes<HTMLDivElement> & { active?: boolean }) {
  return <div {...props} role="tabpanel" hidden={!active} className={cx("yomni-panel-dock-content", className)} />;
}
export function PanelDockLauncher({ className, heading, children, onKeyDown, ...props }: HTMLAttributes<HTMLDivElement> & { heading?: string }) {
  return <div {...props} tabIndex={props.tabIndex ?? 0} aria-label={props["aria-label"] ?? heading} className={cx("yomni-panel-dock-launcher", heading && "yomni-panel-dock-launcher-list", className)} onKeyDown={(event) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if ((event.target as HTMLElement).closest("input, textarea, select, [contenteditable=true]")) return;
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button[data-launcher-action]:not(:disabled)"));
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      buttons[index < 0 ? (event.key === "ArrowDown" ? 0 : buttons.length - 1) : (index + (event.key === "ArrowDown" ? 1 : buttons.length - 1)) % buttons.length]?.focus();
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      buttons[event.key === "Home" ? 0 : buttons.length - 1]?.focus();
    } else {
      const action = buttons.find(button => button.dataset.shortcut?.toLowerCase() === event.key.toLowerCase());
      if (action) { event.preventDefault(); action.click(); }
      else if (event.key === "Enter" && event.target === event.currentTarget && buttons[0]) { event.preventDefault(); buttons[0].click(); }
    }
  }}>
    {heading && <h3 className="yomni-panel-dock-launcher-heading">{heading}</h3>}
    {children}
  </div>;
}
export function PanelDockLauncherItem({ icon, children, shortcut, className, type = "button", ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: ReactNode; shortcut?: string | undefined }) {
  return <Tooltip content={children}><button {...props} type={type} data-launcher-action="" data-shortcut={shortcut} className={cx("yomni-panel-dock-launcher-item", className)}>
    <span className="yomni-panel-dock-launcher-icon" aria-hidden="true">{icon}</span>
    <span className="yomni-panel-dock-launcher-label">{children}</span>
    {shortcut && <kbd>{shortcut}</kbd>}
  </button></Tooltip>;
}
export const PanelResizeHandle = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(function PanelResizeHandle({ className, ...props }, ref) {
  return <div {...props} ref={ref} className={cx("yomni-panel-resize-handle", className)} />;
});
export const PanelDockAction = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement>>(function PanelDockAction({ className, ...props }, ref) {
  return <button {...props} ref={ref} type="button" className={cx("yomni-panel-dock-action", className)} />;
});
