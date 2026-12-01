"use client";
import { Children, createContext, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { ChevronDown, Search, X } from "./icons.js";
import { Input, isImeComposing } from "./primitives.js";
import { Tooltip } from "./tooltip.js";

export const PanelTabStripContext = createContext(false);

function moveTabFocus(event: KeyboardEvent<HTMLDivElement>) {
  const { currentTarget, target, key } = event;
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(key)) return;
  const tabs = Array.from(currentTarget.querySelectorAll<HTMLButtonElement>('button[role="tab"]:not(:disabled)'));
  const index = tabs.indexOf(target as HTMLButtonElement);
  if (index < 0) return;
  const next = key === "Home" ? 0 : key === "End" ? tabs.length - 1
    : (index + (key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
  event.preventDefault();
  tabs[next]?.focus();
}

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
  const keyboardClose = useRef<HTMLButtonElement>(null);
  const [hasOverflow, setHasOverflow] = useState(false);
  const count = Children.count(children);
  const preferredWidth = Math.max(0, count * 204 - 4);
  function rememberKeyboardClose(event: MouseEvent<HTMLDivElement>) {
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-panel-tab-close]");
    const scope = event.currentTarget.getRootNode() as Document | ShadowRoot;
    if (event.detail === 0 && button && scope.activeElement === button)
      keyboardClose.current = button;
  }

  useLayoutEffect(() => {
    const node = viewport.current;
    const closed = keyboardClose.current;
    if (!node || !closed || closed.isConnected) return;
    keyboardClose.current = null;

    const scope = node.getRootNode() as Document | ShadowRoot;
    const document = node.ownerDocument;
    const focused = scope.activeElement ?? document.activeElement;
    // Closing can finish asynchronously, after the user has focused another control.
    if (focused && focused !== document.body && (!("host" in scope) || focused !== scope.host)) return;

    const next = node.querySelector<HTMLButtonElement>('button[role="tab"][aria-selected="true"]:not(:disabled)')
      ?? node.querySelector<HTMLButtonElement>('button[role="tab"]:not(:disabled)')
      ?? trailing.current?.querySelector<HTMLButtonElement>("button:not(:disabled)");
    next?.focus();
  });

  useLayoutEffect(() => {
    const strip = root.current;
    const node = viewport.current;
    const action = trailing.current;
    if (!strip || !node) return;

    const update = () => {
      if (node.querySelector('[data-dragging="true"]')) return;
      const tabs = node.childElementCount;
      const viewportStyle = getComputedStyle(node);
      const actionSpace = action
        ? action.offsetWidth + (parseFloat(getComputedStyle(strip).columnGap) || 0)
        : 0;
      const available = Math.max(0, strip.clientWidth - actionSpace);
      const tabMinimum = parseFloat(viewportStyle.getPropertyValue("--yomni-panel-tab-min-width")) || 0;
      const tabGap = parseFloat(viewportStyle.columnGap) || 0;
      // In very narrow splits each tab is capped by the viewport. Measure that floor
      // without the menu's own width so adding the menu cannot undo the decision.
      const minimumContentWidth =
        tabs * Math.min(tabMinimum, available) + Math.max(0, tabs - 1) * tabGap;
      setHasOverflow(
        tabs > 0 && Math.max(minimumContentWidth, node.scrollWidth) > available + 1,
      );

      const selected = Array.from(node.children).find(child => (child as HTMLElement).dataset.panelTabId === activeId) as HTMLElement | undefined;
      if (!selected) return;
      const bounds = selected.getBoundingClientRect(), area = node.getBoundingClientRect();
      if (bounds.left < area.left) node.scrollLeft -= area.left - bounds.left;
      else if (bounds.right > area.right) node.scrollLeft += bounds.right - area.right;
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(strip);
    observer.observe(node);
    if (action) observer.observe(action);
    for (const child of node.children) observer.observe(child);
    return () => observer.disconnect();
  }, [activeId, children, hasOverflow, trailingAction]);
  return <div ref={root} className="yomni-panel-tab-strip" data-compressed={hasOverflow || undefined}>
    {hasOverflow && <Tooltip content={listLabel}><button type="button" className="yomni-panel-dock-action" aria-label={listLabel} aria-haspopup="dialog" onClick={event => onOpenList(event.currentTarget)}><ChevronDown size={15} /></button></Tooltip>}
    <div ref={viewport} style={{ flexBasis: preferredWidth }} className="yomni-panel-tab-viewport" role="tablist" aria-label={listLabel} onKeyDown={moveTabFocus} onClickCapture={rememberKeyboardClose}>
      <PanelTabStripContext.Provider value>{children}</PanelTabStripContext.Provider>
    </div>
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
    if (isImeComposing(event.nativeEvent)) return;
    if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    const buttons = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>("[data-tab-choice]") ?? []);
    const current = buttons.indexOf(event.target as HTMLButtonElement);
    buttons[current < 0 ? (event.key === "ArrowDown" ? 0 : buttons.length - 1) : (current + (event.key === "ArrowDown" ? 1 : buttons.length - 1)) % buttons.length]?.focus();
  }}>
    <Input label={searchLabel} hideLabel placeholder={searchLabel} leftIcon={<Search size={15} />} value={query} onChange={setQuery} autoFocus onKeyDown={event => {
      if (event.key !== "Enter" || isImeComposing(event.nativeEvent) || !visible[0]) return;
      event.preventDefault();
      onSelect(visible[0].id);
    }} />
    <div className="yomni-panel-tab-list-rows">
      {visible.map(item => <div key={item.id} className="yomni-panel-tab-list-row" data-active={item.id === activeId || undefined}>
        <Tooltip content={item.label}><button type="button" data-tab-choice aria-current={item.id === activeId ? "true" : undefined} onClick={() => onSelect(item.id)}>{item.icon}<span>{item.label}</span></button></Tooltip>
        <Tooltip content={closeLabel}><button type="button" className="yomni-panel-dock-action" aria-label={`${closeLabel}: ${item.label}`} onClick={() => onClose(item.id)}><X size={13} /></button></Tooltip>
      </div>)}
      {!visible.length && <div className="yomni-panel-tab-list-empty" role="status">{emptyLabel}</div>}
    </div>
  </div>;
}
