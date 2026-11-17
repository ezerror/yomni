"use client";
import { Children, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Search, X } from "./icons.js";
import { Input } from "./primitives.js";
import { Tooltip } from "./tooltip.js";

/** The list can be hosted in a native popup when a dock contains native views. */
export function PanelTabStrip({ activeId, children, listLabel, onOpenList, trailingAction }: {
  activeId: string;
  children: ReactNode;
  listLabel: string;
  trailingAction?: ReactNode;
  onOpenList(anchor: HTMLElement): void;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const trailing = useRef<HTMLDivElement>(null);
  const [compressed, setCompressed] = useState(false);
  const count = Children.count(children);
  const preferredWidth = Math.max(0, count * 204 - 4);
  useLayoutEffect(() => {
    const measure = () => {
      const width = root.current?.clientWidth ?? 0;
      const reserved = trailing.current?.offsetWidth ?? 0;
      setCompressed(count > 0 && preferredWidth > width - reserved - (reserved ? 4 : 0) + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    if (root.current) observer.observe(root.current);
    if (trailing.current) observer.observe(trailing.current);
    return () => observer.disconnect();
  }, [count, preferredWidth, trailingAction]);
  useLayoutEffect(() => {
    const node = viewport.current;
    if (!node) return;
    const reveal = () => {
      if (node.querySelector('[data-dragging="true"]')) return;
      const selected = Array.from(node.children).find(child => (child as HTMLElement).dataset.panelTabId === activeId) as HTMLElement | undefined;
      if (!selected) return;
      const bounds = selected.getBoundingClientRect(), area = node.getBoundingClientRect();
      if (bounds.left < area.left) node.scrollLeft -= area.left - bounds.left;
      else if (bounds.right > area.right) node.scrollLeft += bounds.right - area.right;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(node);
    for (const child of node.children) observer.observe(child);
    return () => observer.disconnect();
  }, [activeId, children, compressed]);
  return <div ref={root} className="yomni-panel-tab-strip" data-compressed={compressed || undefined}>
    {compressed && <Tooltip content={listLabel}><button type="button" className="yomni-panel-dock-action" aria-label={listLabel} aria-haspopup="dialog" onClick={event => onOpenList(event.currentTarget)}><ChevronDown size={15} /></button></Tooltip>}
    <div ref={viewport} style={{ flexBasis: preferredWidth }} className="yomni-panel-tab-viewport" role="tablist" aria-label={listLabel}>{children}</div>
    {trailingAction && <div ref={trailing} className="yomni-panel-tab-trailing">{trailingAction}</div>}
  </div>;
}

export interface PanelTabListItem { id: string; label: string; icon?: ReactNode }
export function PanelTabList({ items, activeId, searchLabel, emptyLabel, closeLabel, onSelect, onClose }: {
  items: readonly PanelTabListItem[];
  activeId?: string | undefined;
  searchLabel: string;
  emptyLabel: string;
  closeLabel: string;
  onSelect(id: string): void;
  onClose(id: string): void;
}) {
  const [query, setQuery] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const visible = items.filter(item => item.label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  useLayoutEffect(() => {
    const rows = ref.current?.querySelector<HTMLElement>(".yomni-panel-tab-list-rows");
    const selected = rows?.querySelector<HTMLElement>("[data-active]");
    if (!rows) return;
    if (!selected) { rows.scrollTop = 0; return; }
    const row = selected.getBoundingClientRect(), area = rows.getBoundingClientRect();
    if (row.top < area.top) rows.scrollTop -= area.top - row.top;
    else if (row.bottom > area.bottom) rows.scrollTop += row.bottom - area.bottom;
  }, [activeId, query, items.length]);
  return <div className="yomni-panel-tab-list" role="dialog" aria-label={searchLabel} ref={ref} onKeyDown={event => {
    if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    const buttons = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>("[data-tab-choice]") ?? []);
    const current = buttons.indexOf(event.target as HTMLButtonElement);
    buttons[current < 0 ? (event.key === "ArrowDown" ? 0 : buttons.length - 1) : (current + (event.key === "ArrowDown" ? 1 : buttons.length - 1)) % buttons.length]?.focus();
  }}>
    <Input label={searchLabel} hideLabel placeholder={searchLabel} leftIcon={<Search size={15} />} value={query} onChange={setQuery} autoFocus onKeyDown={event => { if (event.key === "Enter" && visible[0]) onSelect(visible[0].id); }} />
    <div className="yomni-panel-tab-list-rows">
      {visible.map(item => <div key={item.id} className="yomni-panel-tab-list-row" data-active={item.id === activeId || undefined}>
        <Tooltip content={item.label}><button type="button" data-tab-choice aria-current={item.id === activeId ? "true" : undefined} onClick={() => onSelect(item.id)}>{item.icon}<span>{item.label}</span></button></Tooltip>
        <Tooltip content={closeLabel}><button type="button" className="yomni-panel-dock-action" aria-label={`${closeLabel}: ${item.label}`} onClick={() => onClose(item.id)}><X size={13} /></button></Tooltip>
      </div>)}
      {!visible.length && <div className="yomni-panel-tab-list-empty" role="status">{emptyLabel}</div>}
    </div>
  </div>;
}
