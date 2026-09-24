"use client";
import { useRef, useState, type ReactNode } from "react";
import { ChevronRight, MoreHorizontal, type LucideIcon } from "lucide-react";
import { PopoverMorph } from "./popover-morph.js";
import { cx } from "./provider.js";

export interface MenuItem { label: string; icon?: LucideIcon; shortcut?: string; onSelect?: () => void; children?: readonly MenuItem[]; separatorBefore?: boolean; danger?: boolean; disabled?: boolean; }
export function Menu({ children, items, label = "More actions", className }: { children: ReactNode; items: readonly MenuItem[]; label?: string; className?: string }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<HTMLElement | { x: number; y: number } | null>(null);
  const [submenu, setSubmenu] = useState<string | null>(null);
  return <div className={cx("mu-menu-host", className)} onContextMenu={(event) => { event.preventDefault(); setAnchor({ x: event.clientX, y: event.clientY }); setOpen(true); }}>
    {children}<button ref={trigger} type="button" className="mu-menu-trigger" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={(event) => { event.stopPropagation(); setAnchor(trigger.current); setOpen(!open); }}><MoreHorizontal size={17} /></button>
    <PopoverMorph open={open} onOpenChange={setOpen} anchor={anchor}><div className="mu-menu-panel" role="menu" aria-label={label}>{items.map((item, index) => <div className="mu-menu-entry" key={`${item.label}-${index}`} onMouseEnter={() => setSubmenu(item.children ? item.label : null)}>{item.separatorBefore && <div className="mu-menu-separator" role="separator" />}<button type="button" role="menuitem" aria-haspopup={item.children ? "menu" : undefined} aria-expanded={item.children ? submenu === item.label : undefined} disabled={item.disabled} className={cx("mu-menu-item", item.danger && "mu-menu-item-danger")} onClick={() => { if (item.children) setSubmenu(submenu === item.label ? null : item.label); else { setOpen(false); item.onSelect?.(); } }}>{item.icon && <item.icon size={16} />}<span>{item.label}</span>{item.shortcut && <kbd>{item.shortcut}</kbd>}{item.children && <ChevronRight size={14} />}</button>{item.children && submenu === item.label && <div className="mu-menu-submenu" role="menu" aria-label={item.label}>{item.children.map((child) => <button key={child.label} type="button" role="menuitem" disabled={child.disabled} className={cx("mu-menu-item", child.danger && "mu-menu-item-danger")} onClick={() => { setOpen(false); setSubmenu(null); child.onSelect?.(); }}>{child.icon && <child.icon size={16} />}<span>{child.label}</span></button>)}</div>}</div>)}</div></PopoverMorph>
  </div>;
}
