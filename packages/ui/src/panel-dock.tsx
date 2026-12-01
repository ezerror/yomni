"use client";
export { PanelTabStrip, PanelTabList, type PanelTabListItem } from "./panel-tab-strip.js";
import { forwardRef, useContext, useLayoutEffect, useRef, type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode } from "react";
import { PanelTabStripContext } from "./panel-tab-strip.js";
import { Tooltip } from "./tooltip.js";
import { X } from "./icons.js";
import { cx } from "./provider.js";

export const PanelDockSurface = forwardRef<HTMLElement, HTMLAttributes<HTMLElement>>(function PanelDockSurface({ className, onClickCapture, ...props }, ref) {
  const keyboardLaunch = useRef<{ surface: HTMLElement; launcher: HTMLElement } | null>(null);
  useLayoutEffect(() => {
    const launch = keyboardLaunch.current;
    if (!launch || launch.launcher.isConnected) return;
    keyboardLaunch.current = null;

    const { surface } = launch;
    const scope = surface.getRootNode() as Document | ShadowRoot;
    const focused = scope.activeElement ?? surface.ownerDocument.activeElement;
    // The panel can open after the user has already focused another control.
    if (focused && focused !== surface.ownerDocument.body && (!("host" in scope) || focused !== scope.host)) return;

    const tabs = surface.querySelectorAll<HTMLButtonElement>('button[role="tab"][aria-selected="true"]:not(:disabled)');
    Array.from(tabs).find(tab => tab.closest(".yomni-panel-dock") === surface)?.focus({ preventScroll: true });
  });

  return <aside {...props} ref={ref} className={cx("yomni-panel-dock", className)} onClickCapture={event => {
    onClickCapture?.(event);
    if (event.defaultPrevented) return;
    const surface = event.currentTarget;
    const action = (event.target as Element).closest("button[data-launcher-action]");
    const launcher = action?.closest<HTMLElement>(".yomni-panel-dock-launcher");
    if (!launcher || launcher.closest(".yomni-panel-dock") !== surface) return;
    const scope = surface.getRootNode() as Document | ShadowRoot;
    keyboardLaunch.current = event.detail === 0 && launcher.contains(scope.activeElement)
      ? { surface, launcher }
      : null;
  }} />;
});
export function PanelDockHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div {...props} className={cx("yomni-panel-dock-header", className)} />;
}
export function PanelDockToolbar({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div {...props} className={cx("yomni-panel-dock-toolbar", className)} />;
}
export function PanelDockTab({ id, active, icon, children, title, closeLabel = "Close tab", onSelect, onClose, className }: {
  id?: string;
  active?: boolean;
  icon?: ReactNode;
  children: ReactNode;
  title?: string;
  closeLabel?: string;
  onSelect?: () => void;
  onClose?: () => void;
  className?: string;
}) {
  const grouped = useContext(PanelTabStripContext);
  const tabIndex = grouped && active === false ? -1 : undefined;
  return <div className={cx("yomni-panel-dock-tab", active && "is-active", className)}>
    <Tooltip content={title}><button id={id} type="button" role="tab" aria-selected={active} tabIndex={tabIndex} onClick={onSelect}>{icon}<span>{children}</span></button></Tooltip>
    {onClose && <button type="button" data-panel-tab-close="" className="yomni-panel-dock-tab-close" aria-label={closeLabel} tabIndex={tabIndex} onClick={onClose}><X size={13} /></button>}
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
