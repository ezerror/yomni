"use client";

import { Fragment, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronRight, Search } from "./icons.js";
import { Dialog as RadixDialog } from "radix-ui";
import { cx, useUi } from "./provider.js";
import { isImeComposing } from "./primitives.js";
import { Tooltip } from "./tooltip.js";

export interface CommandMenuItem {
  id: string;
  label: string;
  group?: string;
  /** Shared heading for consecutive related options within a category. */
  subgroup?: { id: string; label: string; description?: string; icon?: ReactNode };
  description?: string;
  /** A matching excerpt from the item's content, displayed below its label. */
  excerpt?: string;
  keywords?: readonly string[];
  shortcut?: string;
  icon?: ReactNode;
  disabled?: boolean;
  secondaryAction?: { label: string; expanded?: boolean; controls?: string; run(): void };
  kind?: "action" | "navigation" | "help" | "conversation";
}

export interface CommandMenuTab { id: string; label: string; kind?: CommandMenuItem["kind"] }

export interface CommandMenuProps {
  items: readonly CommandMenuItem[];
  onSelect: (item: CommandMenuItem) => void | Promise<void>;
  /** IDs promoted into their own section while the search is empty. */
  suggestions?: readonly string[];
  tabs?: readonly CommandMenuTab[];
  tabsLabel?: string;
  tabsHintLabel?: string;
  suggestionsLabel?: string;
  placeholder?: string;
  emptyLabel?: string;
  selectLabel?: string;
  closeLabel?: string;
  className?: string;
  onClose?: () => void;
  onQueryChange?: (query: string) => void;
  afterSearch?: ReactNode;
  showFooter?: boolean;
  /** Search-driven callers can supply already ranked and filtered results. */
  filterItems?: boolean;
}

export function filterCommandMenuItems(items: readonly CommandMenuItem[], query: string): CommandMenuItem[] {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [...items];
  return items.filter(item => {
    const haystack = [item.label, item.group, item.subgroup?.label, item.subgroup?.description, item.description, item.excerpt, item.id, ...(item.keywords ?? [])].join(" ").toLocaleLowerCase();
    return words.every(word => haystack.includes(word));
  });
}

function CommandMenuExcerpt({ text, query }: { text: string; query: string }) {
  const term = query.trim().replace(/\s+/g, " ");
  const match = term && new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu").exec(text);
  if (!match) return <span className="yomni-command-menu-excerpt">{text}</span>;

  const leading = Array.from(text.slice(0, match.index));
  const before = leading.length > 12 ? `…${leading.slice(-12).join("")}` : leading.join("");
  const after = text.slice(match.index + match[0].length);
  return <span className="yomni-command-menu-excerpt">{before}<mark>{match[0]}</mark>{after}</span>;
}

export function CommandMenu({ items, onSelect, suggestions = [], tabs = [], tabsLabel = "Command categories", tabsHintLabel = "Tabs", suggestionsLabel = "Recent", placeholder = "Search commands…", emptyLabel = "No matching commands", selectLabel = "Select", closeLabel = "Close", className, onClose, onQueryChange, filterItems = true, afterSearch, showFooter = true }: CommandMenuProps) {
  const [query, setQuery] = useState("");
  const [activeTab, setActiveTab] = useState(tabs[0]?.id ?? "");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();
  const visible = useMemo(() => {
    const kind = tabs.find(tab => tab.id === activeTab)?.kind;
    const candidates = kind ? items.filter(item => item.kind === kind) : items;
    return filterItems ? filterCommandMenuItems(candidates, query) : candidates;
  }, [items, query, tabs, activeTab, filterItems]);
  const sections = useMemo(() => {
    const result: { heading: string | null; items: CommandMenuItem[] }[] = [];
    const byGroup = new Map<string | null, CommandMenuItem[]>();
    const recent = query.trim() ? [] : suggestions.map(id => visible.find(item => item.id === id)).filter((item): item is CommandMenuItem => !!item);
    if (recent.length) result.push({ heading: suggestionsLabel, items: recent });
    const promoted = new Set(recent.map(item => item.id));
    for (const item of visible) {
      if (promoted.has(item.id)) continue;
      const group = item.group ?? null;
      let bucket = byGroup.get(group);
      if (!bucket) { bucket = []; byGroup.set(group, bucket); result.push({ heading: group, items: bucket }); }
      bucket.push(item);
    }
    return result;
  }, [visible, query, suggestions, suggestionsLabel]);
  const rows = useMemo(() => sections.flatMap(section => section.items), [sections]);
  const enabled = rows.filter(item => !item.disabled);
  const active = enabled.find(item => item.id === activeId) ?? enabled[0];
  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    const viewport = list.current;
    const row = [...(viewport?.querySelectorAll<HTMLElement>("[data-command-id]") ?? [])].find(node => node.dataset.commandId === active?.id);
    if (!viewport || !row) return;
    const { top, bottom } = row.getBoundingClientRect();
    const viewportTop = viewport.getBoundingClientRect().top + viewport.clientTop;
    const viewportBottom = viewportTop + viewport.clientHeight;
    if (top < viewportTop) viewport.scrollTop += top - viewportTop;
    else if (bottom > viewportBottom) viewport.scrollTop += bottom - viewportBottom;
  }, [active?.id, rows]);
  const move = (step: number) => {
    if (!enabled.length) return;
    const index = enabled.findIndex(item => item.id === active?.id);
    setActiveId(enabled[(index + step + enabled.length) % enabled.length]!.id);
  };
  const moveTab = (step: number) => {
    if (!tabs.length) return;
    const index = Math.max(0, tabs.findIndex(tab => tab.id === activeTab));
    setActiveTab(tabs[(index + step + tabs.length) % tabs.length]!.id);
    setActiveId(null);
  };
  const choose = async (item: CommandMenuItem) => {
    if (busy || item.disabled) return;
    setBusy(true); setError("");
    try { await onSelect(item); onClose?.(); } catch (cause) { setError(String(cause)); }
    finally { setBusy(false); }
  };
  return <div className={cx("yomni-command-menu", className)}>
    <div className="yomni-command-menu-search"><Search size={18} aria-hidden="true" /><input ref={input} role="combobox" aria-label={placeholder} aria-expanded="true" aria-controls={listId} aria-autocomplete="list" aria-activedescendant={active ? `${listId}-${rows.indexOf(active)}` : undefined} autoComplete="off" value={query} placeholder={placeholder} onChange={event => { setQuery(event.target.value); onQueryChange?.(event.target.value); setActiveId(null); }} onKeyDown={event => {
      if (isImeComposing(event.nativeEvent)) return;
      if (event.key === "ArrowDown") { event.preventDefault(); move(1); }
      if (event.key === "ArrowUp") { event.preventDefault(); move(-1); }
      if (tabs.length && event.key === "ArrowLeft" && !event.altKey && !event.ctrlKey && !event.metaKey) { event.preventDefault(); moveTab(-1); }
      if (tabs.length && event.key === "ArrowRight" && !event.altKey && !event.ctrlKey && !event.metaKey) { event.preventDefault(); moveTab(1); }
      if (event.key === "Enter" && active) { event.preventDefault(); void choose(active); }
      if (event.key === "ArrowRight" && event.altKey && active?.secondaryAction) { event.preventDefault(); active.secondaryAction.run(); }
      if (event.key === "Escape" && !onClose && query) { event.preventDefault(); setQuery(""); }
    }} /></div>
    {afterSearch}
    {!!tabs.length && <div className="yomni-command-menu-tabs" role="tablist" aria-label={tabsLabel}>{tabs.map(tab => <button key={tab.id} type="button" role="tab" aria-selected={activeTab === tab.id} tabIndex={activeTab === tab.id ? 0 : -1} onMouseDown={event => event.preventDefault()} onClick={() => { setActiveTab(tab.id); setActiveId(null); input.current?.focus(); }}>{tab.label}</button>)}</div>}
    <div ref={list} id={listId} className="yomni-command-menu-list" role="listbox" aria-label={placeholder} onMouseDown={event => event.preventDefault()}>
      {sections.map((section, sectionIndex) => <div key={`${section.heading ?? "ungrouped"}-${sectionIndex}`} role="group" aria-label={section.heading ?? undefined} className="yomni-command-menu-group">
        {section.heading && <div className="yomni-command-menu-heading" aria-hidden="true">{section.heading}</div>}
        {section.items.map((item, itemIndex) => {
          const index = rows.indexOf(item);
          const subgroup = item.subgroup;
          const startsSubgroup = subgroup && subgroup.id !== section.items[itemIndex - 1]?.subgroup?.id;
          const activate = () => { if (!item.disabled) setActiveId(item.id); };
          const option = <div id={`${listId}-${index}`} data-command-id={item.id} data-subgroup-row={subgroup ? "" : undefined} role="option" aria-selected={item.id === active?.id} aria-disabled={item.disabled || undefined} className="yomni-command-menu-item" onMouseMove={activate} onClick={() => { void choose(item); }}>
              {subgroup && <span className="yomni-command-menu-sr-only">{subgroup.label} {subgroup.description}</span>}
              {item.icon && <span className="yomni-command-menu-icon">{item.icon}</span>}
              <span className="yomni-command-menu-copy" data-has-excerpt={item.excerpt ? "" : undefined}>
                <span className="yomni-command-menu-title-row"><span>{item.label}</span>{item.description && <small>{item.description}</small>}</span>
                {item.excerpt && <CommandMenuExcerpt text={item.excerpt} query={query} />}
              </span>
              {item.shortcut && <kbd>{item.shortcut}</kbd>}
            </div>;
          return <Fragment key={item.id}>
            {startsSubgroup && <div className="yomni-command-menu-subheading" aria-hidden="true">
              {subgroup.icon && <span className="yomni-command-menu-icon">{subgroup.icon}</span>}
              <span className="yomni-command-menu-subheading-label">{subgroup.label}</span>
              {subgroup.description && <small>{subgroup.description}</small>}
            </div>}
            {item.secondaryAction ? (
              <div className="yomni-command-menu-split" role="presentation">
                {option}
                <Tooltip content={item.secondaryAction.label}>
                  <button
                    type="button"
                    className="yomni-command-menu-secondary"
                    aria-label={item.secondaryAction.label}
                    aria-keyshortcuts="Alt+ArrowRight"
                    aria-expanded={item.secondaryAction.expanded}
                    aria-controls={item.secondaryAction.controls}
                    onMouseMove={activate}
                    onFocus={activate}
                    onMouseDown={event => event.stopPropagation()}
                    onClick={() => {
                      activate();
                      item.secondaryAction?.run();
                    }}
                  >
                    <ChevronRight size={14} />
                  </button>
                </Tooltip>
              </div>
            ) : option}
          </Fragment>;
        })}
      </div>)}
      {!rows.length && <div className="yomni-command-menu-empty" role="status">{emptyLabel}</div>}
    </div>
    {error && <div className="yomni-command-menu-error" role="alert">{error}</div>}
    {showFooter && <footer className="yomni-command-menu-footer"><span>↑↓ {selectLabel}</span>{!!tabs.length && <span>←→ {tabsHintLabel}</span>}{onClose && <span>Esc {closeLabel}</span>}{active && <span className="yomni-command-menu-footer-action">{active.label} <kbd>Enter</kbd></span>}</footer>}
  </div>;
}

export interface CommandMenuDialogProps extends Omit<CommandMenuProps, "onClose"> {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: string;
}

export function CommandMenuDialog({ open, onOpenChange, title = "Command menu", ...props }: CommandMenuDialogProps) {
  const { portal } = useUi();
  return <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
    <RadixDialog.Portal container={portal ?? undefined}>
      <RadixDialog.Overlay className="yomni-command-menu-overlay" />
      <RadixDialog.Content className="yomni-command-menu-dialog" aria-describedby={undefined}>
        <RadixDialog.Title className="yomni-command-menu-sr-only">{title}</RadixDialog.Title>
        {open && <CommandMenu {...props} onClose={() => onOpenChange(false)} />}
      </RadixDialog.Content>
    </RadixDialog.Portal>
  </RadixDialog.Root>;
}
